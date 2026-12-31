//! Scheduler for managing download concurrency and throughput.
//!
//! # Design
//!
//! The scheduler controls:
//! - How many jobs run concurrently
//! - How many segments per job
//! - Per-origin connection limits
//! - EWMA-based throughput measurement
//! - Adaptive concurrency: increases only while throughput improves
//!
//! # Invariants
//!
//! - Per-origin connection caps are enforced globally, not per job.
//! - Concurrency increases only while measured effective throughput improves.
//! - Retries use exponential backoff with jitter; `Retry-After` is honored.
//! - A free worker takes half of the largest unfinished range, waiting or in
//!   flight; a byte is never owned by two writers.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rand::Rng;
use tokio::sync::Mutex;
use url::Url;

/// Tracks per-origin connection counts.
///
/// Enforces global (not per-job) connection caps per origin.
#[derive(Debug)]
pub struct ConnectionTracker {
    /// Map from origin (scheme + host + port) to active connection count.
    counts: HashMap<String, usize>,
    /// Maximum connections per origin.
    max_per_origin: usize,
}

impl ConnectionTracker {
    /// Creates a new tracker with the given per-origin limit.
    pub fn new(max_per_origin: usize) -> Self {
        Self {
            counts: HashMap::new(),
            max_per_origin,
        }
    }

    /// Extracts the origin key from a URL.
    fn origin_key(url: &Url) -> String {
        format!(
            "{}://{}:{}",
            url.scheme(),
            url.host_str().unwrap_or("unknown"),
            url.port_or_known_default().unwrap_or(0)
        )
    }

    /// Attempts to acquire a connection slot for the given URL's origin.
    /// Returns `true` if a slot was available.
    pub fn try_acquire(&mut self, url: &Url) -> bool {
        let key = Self::origin_key(url);
        let count = self.counts.entry(key).or_insert(0);
        if *count < self.max_per_origin {
            *count += 1;
            true
        } else {
            false
        }
    }

    /// Releases a connection slot for the given URL's origin.
    pub fn release(&mut self, url: &Url) {
        let key = Self::origin_key(url);
        if let Some(count) = self.counts.get_mut(&key) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                self.counts.remove(&key);
            }
        }
    }

    /// Returns current connection count for the given URL's origin.
    pub fn count(&self, url: &Url) -> usize {
        let key = Self::origin_key(url);
        self.counts.get(&key).copied().unwrap_or(0)
    }
}

/// Exponentially weighted moving average for throughput measurement.
#[derive(Debug, Clone)]
pub struct EwmaThroughput {
    /// Current smoothed value in bytes/second.
    value: f64,
    /// Smoothing factor (0.0–1.0). Higher = more weight on recent samples.
    alpha: f64,
    /// Whether any sample has been recorded yet.
    initialized: bool,
    /// When the last sample was recorded.
    last_sample_time: Option<Instant>,
}

impl EwmaThroughput {
    /// Creates a new EWMA with the given smoothing factor.
    pub fn new(alpha: f64) -> Self {
        Self {
            value: 0.0,
            alpha: alpha.clamp(0.01, 1.0),
            initialized: false,
            last_sample_time: None,
        }
    }

    /// Records a throughput sample (bytes transferred in the given duration).
    pub fn record(&mut self, bytes: u64, duration: Duration) {
        let secs = duration.as_secs_f64();
        if secs <= 0.0 {
            return;
        }
        let sample = bytes as f64 / secs;

        if self.initialized {
            self.value = self.alpha * sample + (1.0 - self.alpha) * self.value;
        } else {
            self.value = sample;
            self.initialized = true;
        }
        self.last_sample_time = Some(Instant::now());
    }

    /// Returns the current smoothed throughput in bytes/second.
    pub fn value(&self) -> f64 {
        self.value
    }

    /// Returns true if any samples have been recorded.
    pub fn is_initialized(&self) -> bool {
        self.initialized
    }
}

/// Calculates retry delay with exponential backoff and jitter.
///
/// # Arguments
///
/// * `attempt` - Retry attempt number (0-indexed).
/// * `base_delay_ms` - Base delay in milliseconds.
/// * `max_delay_ms` - Maximum delay cap in milliseconds.
/// * `retry_after_secs` - Optional `Retry-After` value from server.
///
/// # Returns
///
/// The delay duration to wait before the next retry.
pub fn retry_delay(
    attempt: u32,
    base_delay_ms: u64,
    max_delay_ms: u64,
    retry_after_secs: Option<u64>,
) -> Duration {
    // If server specified Retry-After, use it as the minimum.
    if let Some(ra) = retry_after_secs {
        let server_delay = Duration::from_secs(ra);
        let max = Duration::from_millis(max_delay_ms);
        return server_delay.max(max.min(Duration::from_millis(base_delay_ms)));
    }

    // Exponential backoff: base * 2^attempt
    let exp_delay = base_delay_ms.saturating_mul(1u64.checked_shl(attempt).unwrap_or(u64::MAX));
    let capped = exp_delay.min(max_delay_ms);

    // Add jitter: random value between 0 and capped.
    let mut rng = rand::thread_rng();
    let jitter = rng.gen_range(0..=capped);
    let total = capped.saturating_add(jitter) / 2; // Average of capped and jitter.

    Duration::from_millis(total.min(max_delay_ms))
}

/// Thread-safe wrapper around the connection tracker.
pub type SharedConnectionTracker = Arc<Mutex<ConnectionTracker>>;

/// Observation windows (about 250 ms each) given to a changed worker count
/// before it is judged. A new connection first pays for DNS, TCP, TLS and slow
/// start, so measuring sooner makes every extra connection look useless.
const SETTLE_WINDOWS: u32 = 4;
/// Windows averaged for one measurement.
const MEASURE_WINDOWS: u32 = 4;
/// First and longest pause between probes after one brought no gain. Networks
/// change during a long download, so a rejected count is never final.
const RETRY_WINDOWS: u32 = 120;
const MAX_RETRY_WINDOWS: u32 = 960;
/// Pause after a connection failure, and the time one burst of resets counts
/// as a single event.
const FAILURE_WINDOWS: u32 = 40;
const BURST_WINDOWS: u32 = 8;

/// Running average over a fixed number of windows, after a settling period.
#[derive(Default)]
struct Sample {
    skip: u32,
    sum: f64,
    count: u32,
}
impl Sample {
    fn settling() -> Self {
        Self {
            skip: SETTLE_WINDOWS,
            ..Self::default()
        }
    }
    fn add(&mut self, value: f64) -> Option<f64> {
        if self.skip > 0 {
            self.skip -= 1;
            return None;
        }
        self.sum += value;
        self.count += 1;
        (self.count >= MEASURE_WINDOWS).then(|| self.sum / f64::from(self.count))
    }
}

enum Phase {
    /// Measuring the current worker count.
    Baseline(Sample),
    /// Measuring a raised count against the previous one.
    Probe {
        old: usize,
        baseline: f64,
        latency_ms: Option<f64>,
        sample: Sample,
    },
    /// Holding a count until the pause ends or throughput clearly changes.
    Hold { baseline: Option<f64>, left: u32 },
}

/// Throughput hill-climber: raises the worker count in growing steps while the
/// aggregate gain justifies it, holds on a plateau, and probes again later.
pub struct AdaptiveConcurrency {
    limit: usize,
    max: usize,
    phase: Phase,
    /// Next pause after a probe without gain; doubles up to the maximum.
    retry: u32,
    /// Windows left in which further failures belong to the same burst.
    burst: u32,
    latency_ms: Option<f64>,
}
impl AdaptiveConcurrency {
    /// Start with four workers when allowed, fewer than a browser opens to one
    /// host. Failures still cut that count immediately.
    pub fn new(max: usize) -> Self {
        Self {
            limit: max.clamp(1, 4),
            max: max.max(1),
            phase: Phase::Baseline(Sample::settling()),
            retry: RETRY_WINDOWS,
            burst: 0,
            latency_ms: None,
        }
    }
    /// Current worker admission limit.
    pub fn limit(&self) -> usize {
        self.limit
    }
    /// Connection resets and throttling cut admission immediately, once per
    /// burst. Header latency is retained as a saturation signal for probes.
    pub fn health(&mut self, failures: u32, latency_ms: f64) {
        if failures > 0 && self.burst == 0 {
            self.limit = (self.limit / 2).max(1);
            self.burst = BURST_WINDOWS;
            self.phase = Phase::Hold {
                baseline: None,
                left: FAILURE_WINDOWS.max(self.retry / 3),
            };
            self.retry = (self.retry * 2).min(MAX_RETRY_WINDOWS);
        }
        if latency_ms.is_finite() && latency_ms > 0.0 {
            self.latency_ms = Some(
                self.latency_ms
                    .map_or(latency_ms, |old| old * 0.7 + latency_ms * 0.3),
            );
        }
    }
    /// Feed one throughput window. A raised count stays only when it returns at
    /// least a quarter of the ideal proportional gain, and never less than 10%,
    /// so ordinary noise on a full link cannot pass as an improvement.
    pub fn observe(&mut self, throughput: f64) {
        self.burst = self.burst.saturating_sub(1);
        if !throughput.is_finite() || throughput <= 0.0 {
            return;
        }
        match &mut self.phase {
            Phase::Baseline(sample) => {
                if let Some(baseline) = sample.add(throughput) {
                    self.advance(baseline);
                }
            }
            Phase::Probe {
                old,
                baseline,
                latency_ms,
                sample,
            } => {
                let Some(candidate) = sample.add(throughput) else {
                    return;
                };
                let (old, baseline) = (*old, *baseline);
                let ideal = self.limit as f64 / old as f64 - 1.0;
                let slower = latency_ms
                    .zip(self.latency_ms)
                    .is_some_and(|(before, after)| {
                        after > before * 1.5 && candidate < baseline * 1.25
                    });
                if candidate >= baseline * (1.0 + (ideal * 0.25).max(0.10)) && !slower {
                    self.retry = RETRY_WINDOWS;
                    self.advance(candidate);
                } else {
                    self.limit = old;
                    self.phase = Phase::Hold {
                        baseline: Some(baseline),
                        left: self.retry,
                    };
                    self.retry = (self.retry * 2).min(MAX_RETRY_WINDOWS);
                }
            }
            Phase::Hold { baseline, left } => {
                *left = left.saturating_sub(1);
                let settled = *baseline.get_or_insert(throughput);
                // Fewer connections never make a slower link faster, so a drop
                // is measured again like a rise, without lowering the count.
                let changed = (throughput - settled).abs() > settled * 0.25;
                if *left == 0 || (changed && self.burst == 0) {
                    self.phase = Phase::Baseline(Sample::settling());
                }
            }
        }
    }
    /// Try half as many workers again, or hold at the configured maximum.
    fn advance(&mut self, baseline: f64) {
        if self.limit >= self.max {
            self.phase = Phase::Hold {
                baseline: Some(baseline),
                left: MAX_RETRY_WINDOWS,
            };
            return;
        }
        let old = self.limit;
        self.limit = (old + (old / 2).max(1)).min(self.max);
        self.phase = Phase::Probe {
            old,
            baseline,
            latency_ms: self.latency_ms,
            sample: Sample::settling(),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Drive the controller against a link model: `rate` maps workers to speed,
    /// and the engine's EWMA delays what the controller sees.
    fn drive(scheduler: &mut AdaptiveConcurrency, windows: usize, rate: impl Fn(usize) -> f64) {
        let mut ewma = EwmaThroughput::new(0.3);
        for _ in 0..windows {
            ewma.record(rate(scheduler.limit()) as u64, Duration::from_secs(1));
            scheduler.observe(ewma.value());
        }
    }

    #[test]
    fn per_connection_throttling_climbs_to_the_maximum() {
        let mut scheduler = AdaptiveConcurrency::new(12);
        assert_eq!(scheduler.limit(), 4);
        drive(&mut scheduler, 60, |workers| workers as f64 * 1_000_000.0);
        assert_eq!(scheduler.limit(), 12);
    }

    #[test]
    fn a_failure_burst_cuts_once_and_the_count_recovers() {
        let mut scheduler = AdaptiveConcurrency::new(8);
        for _ in 0..4 {
            scheduler.health(1, 0.0);
        }
        assert_eq!(scheduler.limit(), 2);
        drive(&mut scheduler, 200, |workers| workers as f64 * 1_000_000.0);
        assert_eq!(scheduler.limit(), 8);
    }

    #[test]
    fn a_rejected_probe_is_repeated_after_the_network_improves() {
        let mut scheduler = AdaptiveConcurrency::new(12);
        drive(&mut scheduler, 40, |_| 5_000_000.0);
        assert_eq!(scheduler.limit(), 4);
        drive(&mut scheduler, 60, |workers| workers as f64 * 2_000_000.0);
        assert_eq!(scheduler.limit(), 12);
    }

    proptest::proptest! {
        #[test]
        fn saturated_link_probes_rarely_and_returns(noise in proptest::collection::vec(-4i32..=4, 100..300), max in 4usize..128) {
            let mut scheduler=AdaptiveConcurrency::new(max);let mut changes=0;let mut previous=scheduler.limit();
            for sample in noise {scheduler.observe(100.0+sample as f64);if scheduler.limit()!=previous {changes+=1;previous=scheduler.limit();}proptest::prop_assert!(scheduler.limit()>=1 && scheduler.limit()<=max);}
            proptest::prop_assert!(changes<=4);proptest::prop_assert!(scheduler.limit()<=6);
        }
    }

    #[test]
    fn test_connection_tracker_basic() {
        let mut tracker = ConnectionTracker::new(2);
        let url = Url::parse("https://example.com/file.zip").unwrap();

        assert!(tracker.try_acquire(&url));
        assert_eq!(tracker.count(&url), 1);
        assert!(tracker.try_acquire(&url));
        assert_eq!(tracker.count(&url), 2);
        assert!(!tracker.try_acquire(&url)); // At limit.

        tracker.release(&url);
        assert_eq!(tracker.count(&url), 1);
        assert!(tracker.try_acquire(&url));
    }

    #[test]
    fn test_connection_tracker_per_origin() {
        let mut tracker = ConnectionTracker::new(1);
        let url1 = Url::parse("https://example.com/a.zip").unwrap();
        let url2 = Url::parse("https://other.com/b.zip").unwrap();

        assert!(tracker.try_acquire(&url1));
        assert!(tracker.try_acquire(&url2)); // Different origin.
        assert!(!tracker.try_acquire(&url1)); // Same origin, at limit.
    }

    #[test]
    fn test_ewma_throughput() {
        let mut ewma = EwmaThroughput::new(0.5);
        assert!(!ewma.is_initialized());

        ewma.record(1000, Duration::from_secs(1));
        assert!(ewma.is_initialized());
        assert!((ewma.value() - 1000.0).abs() < 0.01);

        ewma.record(2000, Duration::from_secs(1));
        // 0.5 * 2000 + 0.5 * 1000 = 1500
        assert!((ewma.value() - 1500.0).abs() < 0.01);
    }

    #[test]
    fn test_retry_delay_exponential() {
        let d0 = retry_delay(0, 500, 60_000, None);
        let d1 = retry_delay(1, 500, 60_000, None);
        let d2 = retry_delay(2, 500, 60_000, None);

        // With jitter these are not deterministic, but should be bounded.
        assert!(d0 <= Duration::from_millis(60_000));
        assert!(d1 <= Duration::from_millis(60_000));
        assert!(d2 <= Duration::from_millis(60_000));
    }

    #[test]
    fn test_retry_delay_with_retry_after() {
        let d = retry_delay(0, 500, 60_000, Some(30));
        assert_eq!(d, Duration::from_secs(30));
    }

    #[test]
    fn test_retry_delay_retry_after_capped() {
        let d = retry_delay(0, 500, 10_000, Some(30));
        assert_eq!(d, Duration::from_secs(30));
    }
}
