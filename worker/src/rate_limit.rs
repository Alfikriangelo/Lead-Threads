use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static BUCKETS: RefCell<HashMap<String, (i64, f64)>> = RefCell::new(HashMap::new());
}

/// Small in-memory fixed-window limiter, scoped per Worker isolate. Mirrors
/// the Next.js implementation's per-instance protection.
pub fn enforce(user_id: &str, action: &str, limit: i64, window_ms: f64) -> bool {
    let key = format!("{user_id}:{action}");
    let now = crate::api::now_ms();
    BUCKETS.with(|buckets| {
        let mut map = buckets.borrow_mut();
        if map.len() > 5_000 {
            map.retain(|_, (_, reset_at)| *reset_at > now);
        }
        match map.get_mut(&key) {
            Some((count, reset_at)) if *reset_at > now => {
                if *count >= limit {
                    return false;
                }
                *count += 1;
                true
            }
            _ => {
                map.insert(key, (1, now + window_ms));
                true
            }
        }
    })
}
