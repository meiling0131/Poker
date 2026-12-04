//! The monotonic clock behind the solvers' time budgets: std's `Instant` natively. A browser's WebAssembly module
//! (wasm32-unknown-unknown) has no clock of its own, so there it reads milliseconds from the page's
//! `performance.now()`, which the module imports as `env.now_ms`.
#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
pub use std::time::Instant;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub use web::Instant;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
mod web {
    use std::time::Duration;

    #[link(wasm_import_module = "env")]
    extern "C" {
        fn now_ms() -> f64;
    }

    /// milliseconds since the page started
    #[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
    pub struct Instant(f64);

    impl Instant {
        pub fn now() -> Instant { Instant(unsafe { now_ms() }) }
        pub fn elapsed(&self) -> Duration { Instant::now() - *self }
    }

    impl std::ops::Sub for Instant {
        type Output = Duration;
        fn sub(self, earlier: Instant) -> Duration { Duration::from_secs_f64(((self.0 - earlier.0) / 1000.0).max(0.0)) }
    }
}
