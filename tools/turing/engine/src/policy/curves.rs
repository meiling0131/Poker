// From first visits to five stack-share bins in simulated matches.
pub(super) const CURVES: [[f64;5];6] = [
    [0.0, 0.0, 0.0, 0.0, 0.0], // balanced
    [0.543, 0.707, 0.815, 0.916, 0.871], // nit
    [1.8, 1.8, 1.8, 1.8, 1.8], // call
    [0.27, 0.281, 0.317, 0.465, 0.499], // lag
    [1.114, 1.257, 1.233, 1.216, 1.128], // raise
    [0.521, 0.574, 0.571, 0.519, 0.497], // shove70
];
