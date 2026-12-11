//! Systèmes sans remplissage des applications.

use super::{FieldRect, FocusChange, PopupWindow};

pub const SUPPORTED: bool = false;

pub type Target = ();

pub fn watch(
    _is_enabled: Box<dyn Fn() -> bool + Send + Sync>,
    _on_change: Box<dyn Fn(FocusChange) + Send + Sync>,
) {
}

pub fn show_popup(_window: &PopupWindow, _rect: &FieldRect, _rows: usize) {}

pub fn fill(_target: &Target, _value: &str) -> Result<(), String> {
    Err("Le remplissage des applications n’est pas disponible sur ce système.".to_string())
}

pub fn needs_permission(_prompt: bool) -> bool {
    false
}
