#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use syn::visit::Visit;
    use syn::{Attribute, FnArg, ItemFn, Pat, Type};
    use walkdir::WalkDir;

    const FORBIDDEN_TYPE_NAMES: &[&str] = &["Path", "PathBuf", "OsStr", "OsString"];

    struct CommandInspector {
        violations: Vec<String>,
    }

    fn is_tauri_command(attrs: &[Attribute]) -> bool {
        attrs.iter().any(|attr| {
            let path = attr.path();
            path.is_ident("command")
                || (path.segments.len() == 2
                    && path.segments[0].ident == "tauri"
                    && path.segments[1].ident == "command")
        })
    }

    fn type_mentions_forbidden_path(ty: &Type) -> bool {
        match ty {
            Type::Path(tp) => tp.path.segments.iter().any(|seg| {
                if FORBIDDEN_TYPE_NAMES.contains(&seg.ident.to_string().as_str()) {
                    return true;
                }
                if let syn::PathArguments::AngleBracketed(args) = &seg.arguments {
                    return args.args.iter().any(|arg| {
                        if let syn::GenericArgument::Type(inner) = arg {
                            type_mentions_forbidden_path(inner)
                        } else {
                            false
                        }
                    });
                }
                false
            }),
            Type::Reference(r) => type_mentions_forbidden_path(&r.elem),
            Type::Slice(s) => type_mentions_forbidden_path(&s.elem),
            Type::Tuple(t) => t.elems.iter().any(type_mentions_forbidden_path),
            _ => false,
        }
    }

    impl<'ast> Visit<'ast> for CommandInspector {
        fn visit_item_fn(&mut self, node: &'ast ItemFn) {
            if is_tauri_command(&node.attrs) {
                let fn_name = node.sig.ident.to_string();
                for input in &node.sig.inputs {
                    if let FnArg::Typed(pat_type) = input {
                        if let Pat::Ident(pat_ident) = &*pat_type.pat {
                            let arg_name = pat_ident.ident.to_string().to_ascii_lowercase();
                            if arg_name.contains("path") {
                                self.violations.push(format!(
                                    "command `{fn_name}` takes path-named argument `{arg_name}`"
                                ));
                            }
                        }
                        if type_mentions_forbidden_path(&pat_type.ty) {
                            self.violations.push(format!(
                                "command `{fn_name}` accepts a forbidden filesystem path type"
                            ));
                        }
                    }
                }
            }
            syn::visit::visit_item_fn(self, node);
        }
    }

    #[test]
    fn no_tauri_command_accepts_a_filesystem_path_from_frontend() {
        let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut inspector = CommandInspector {
            violations: Vec::new(),
        };

        for entry in WalkDir::new(src_dir).into_iter().flatten() {
            if entry.path().extension().and_then(|e| e.to_str()) == Some("rs") {
                let content = fs::read_to_string(entry.path()).expect("read rust source");
                let ast = syn::parse_file(&content).expect("parse rust source");
                inspector.visit_file(&ast);
            }
        }

        assert!(
            inspector.violations.is_empty(),
            "IPC zero-path security rule violated:\n{}",
            inspector.violations.join("\n")
        );
    }

    #[test]
    fn all_tauri_commands_are_declared_in_build_manifest_and_capabilities() {
        struct CommandCollector {
            names: Vec<String>,
        }
        impl<'ast> Visit<'ast> for CommandCollector {
            fn visit_item_fn(&mut self, node: &'ast ItemFn) {
                if is_tauri_command(&node.attrs) {
                    self.names.push(node.sig.ident.to_string());
                }
                syn::visit::visit_item_fn(self, node);
            }
        }

        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let src_dir = manifest_dir.join("src");
        let mut collector = CommandCollector { names: Vec::new() };

        for entry in WalkDir::new(src_dir).into_iter().flatten() {
            if entry.path().extension().and_then(|e| e.to_str()) == Some("rs") {
                let content = fs::read_to_string(entry.path()).expect("read rust source");
                let ast = syn::parse_file(&content).expect("parse rust source");
                collector.visit_file(&ast);
            }
        }

        let build_rs = fs::read_to_string(manifest_dir.join("build.rs")).expect("read build.rs");
        let cap_json = fs::read_to_string(manifest_dir.join("capabilities").join("default.json"))
            .expect("read capabilities/default.json");

        let mut missing = Vec::new();
        for cmd in &collector.names {
            let quoted_cmd = format!("\"{cmd}\"");
            if !build_rs.contains(&quoted_cmd) {
                missing.push(format!("build.rs missing command {quoted_cmd}"));
            }
            let allow_perm = format!("\"allow-{}\"", cmd.replace('_', "-"));
            if !cap_json.contains(&allow_perm) {
                missing.push(format!(
                    "capabilities/default.json missing permission {allow_perm}"
                ));
            }
        }

        assert!(
            !collector.names.is_empty(),
            "expected at least one #[tauri::command]"
        );
        assert!(
            missing.is_empty(),
            "Tauri ACL drift detected:\n{}",
            missing.join("\n")
        );
    }
}
