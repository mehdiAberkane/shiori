use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

pub const DEFAULT_VIEW_CACHE_MAX_BYTES: usize = 128 * 1024 * 1024; // 128 MiB
pub const VIEW_WIDTH_TIERS: &[u32] = &[1280, 1920, 2560, 3840];

/// Snaps a requested display width (in physical pixels) to a fixed tier so both
/// the Rust LRU cache and WebView2 HTTP cache achieve high hit rates.
#[must_use]
pub fn select_view_width_tier(requested_width: u32) -> u32 {
    for &tier in VIEW_WIDTH_TIERS {
        if requested_width <= tier {
            return tier;
        }
    }
    *VIEW_WIDTH_TIERS.last().unwrap_or(&3840)
}

struct CachedVariant {
    bytes: Arc<[u8]>,
    mime: &'static str,
}

struct ViewCacheInner {
    max_bytes: usize,
    current_bytes: usize,
    entries: HashMap<String, CachedVariant>,
    lru_order: VecDeque<String>,
}

/// Thread-safe, byte-bounded LRU memory cache for screen-sized viewer variants.
pub struct ViewVariantCache {
    inner: Mutex<ViewCacheInner>,
}

impl Default for ViewVariantCache {
    fn default() -> Self {
        Self::new(DEFAULT_VIEW_CACHE_MAX_BYTES)
    }
}

impl ViewVariantCache {
    #[must_use]
    pub fn new(max_bytes: usize) -> Self {
        Self {
            inner: Mutex::new(ViewCacheInner {
                max_bytes,
                current_bytes: 0,
                entries: HashMap::new(),
                lru_order: VecDeque::new(),
            }),
        }
    }

    /// Returns a shared reference (`Arc<[u8]>`) to the cached variant bytes and MIME type
    /// without copying megabytes under the mutex, promoting the key to most-recently-used on hit.
    #[must_use]
    pub fn get(&self, key: &str) -> Option<(Arc<[u8]>, &'static str)> {
        let mut guard = self.inner.lock().expect("view cache poisoned");
        let result = guard
            .entries
            .get(key)
            .map(|entry| (Arc::clone(&entry.bytes), entry.mime));
        if result.is_some() {
            if let Some(pos) = guard.lru_order.iter().position(|k| k == key) {
                guard.lru_order.remove(pos);
            }
            guard.lru_order.push_back(key.to_string());
        }
        result
    }

    /// Inserts a variant into the cache, evicting least-recently-used entries until the
    /// byte budget is respected. Entries larger than `max_bytes` are not cached.
    pub fn insert(&self, key: String, bytes: impl Into<Arc<[u8]>>, mime: &'static str) {
        let bytes: Arc<[u8]> = bytes.into();
        let mut guard = self.inner.lock().expect("view cache poisoned");
        let entry_len = bytes.len();
        if entry_len == 0 || entry_len > guard.max_bytes {
            return;
        }

        if let Some(prev) = guard.entries.remove(&key) {
            guard.current_bytes = guard.current_bytes.saturating_sub(prev.bytes.len());
            if let Some(pos) = guard.lru_order.iter().position(|k| k == &key) {
                guard.lru_order.remove(pos);
            }
        }

        while guard.current_bytes + entry_len > guard.max_bytes {
            let Some(oldest_key) = guard.lru_order.pop_front() else {
                break;
            };
            if let Some(removed) = guard.entries.remove(&oldest_key) {
                guard.current_bytes = guard.current_bytes.saturating_sub(removed.bytes.len());
            }
        }

        guard.current_bytes += entry_len;
        guard
            .entries
            .insert(key.clone(), CachedVariant { bytes, mime });
        guard.lru_order.push_back(key);
    }

    #[must_use]
    pub fn current_bytes(&self) -> usize {
        self.inner
            .lock()
            .expect("view cache poisoned")
            .current_bytes
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("view cache poisoned");
        guard.entries.clear();
        guard.lru_order.clear();
        guard.current_bytes = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snaps_widths_to_expected_fixed_tiers() {
        assert_eq!(select_view_width_tier(0), 1280);
        assert_eq!(select_view_width_tier(800), 1280);
        assert_eq!(select_view_width_tier(1280), 1280);
        assert_eq!(select_view_width_tier(1281), 1920);
        assert_eq!(select_view_width_tier(1920), 1920);
        assert_eq!(select_view_width_tier(2400), 2560);
        assert_eq!(select_view_width_tier(3840), 3840);
        assert_eq!(select_view_width_tier(7680), 3840);
    }

    #[test]
    fn evicts_least_recently_used_entries_when_byte_budget_exceeded() {
        let cache = ViewVariantCache::new(100);
        cache.insert("a".to_string(), vec![1u8; 40], "image/jpeg");
        cache.insert("b".to_string(), vec![2u8; 40], "image/jpeg");
        assert_eq!(cache.current_bytes(), 80);

        // Touch `a` so `b` becomes the least recently used
        assert!(cache.get("a").is_some());

        // Insert `c` (40 bytes) -> must evict `b`, keeping `a` and `c`
        cache.insert("c".to_string(), vec![3u8; 40], "image/jpeg");
        assert!(cache.get("b").is_none());
        assert!(cache.get("a").is_some());
        assert!(cache.get("c").is_some());
        assert_eq!(cache.current_bytes(), 80);

        // Oversized entry (> max_bytes) is ignored without clearing existing entries
        cache.insert("huge".to_string(), vec![9u8; 150], "image/jpeg");
        assert!(cache.get("huge").is_none());
        assert_eq!(cache.current_bytes(), 80);
    }
}
