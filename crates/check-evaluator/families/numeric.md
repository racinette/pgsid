# Numeric

Files: `numeric.rs`, `numeric_*.rs`

A numeric payload is a `NumericVar`, the sign, weight, display scale and base-10000 digits the
server stores, and the public numeric of each target holds one. Text is read only at input and
written only at output, so convert a payload by its digits. Rust owns decimal arithmetic, scale
selection, rounding and formatting. Comparisons ignore scale and signed zero; NaNs compare equal
above infinities. Integer casts round halves away from zero; special values return 0A000, range
failures 22003. Named precision modifiers round before checking digit limits. Hashes ignore
sign/scale; binary send retains weight, sign and display scale. Private arithmetic may exceed
stored limits; roots and logarithms retain selected scales. Transcendentals use decimal series
with private float estimates; integer powers use repeated squaring. Products use bounded
base-10000 limbs. Run numeric operation suites and shipment INSERT parity.
