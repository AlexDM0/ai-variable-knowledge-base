/**
 * The dense store's arithmetic. `quantiseInt8` returns the factor `127 / max|x|`; `index/dense.scale`
 * stores its reciprocal so a scan multiplies. The spec pins that relation.
 */

function largestAbsoluteComponent(vector: Float32Array): number {
  let largest = 0;
  for (const component of vector) {
    const magnitude = Math.abs(component);
    if (magnitude > largest) largest = magnitude;
  }
  return largest;
}

/** `-128` is never produced, so the range is symmetric. */
const LARGEST_INT8_MAGNITUDE = 127;

export const VectorUtil = {
  /** A unit-length copy; a zero vector is copied unchanged rather than turned into `NaN`. */
  normalise(vector: Float32Array): Float32Array {
    let sumOfSquares = 0;
    for (const component of vector) sumOfSquares += component * component;
    const length = Math.sqrt(sumOfSquares);
    const normalised = new Float32Array(vector.length);
    if (length === 0) {
      normalised.set(vector);
      return normalised;
    }
    for (let position = 0; position < vector.length; position++) normalised[position] = vector[position]! / length;
    return normalised;
  },

  /** Per-row scale, so small-component rows keep their resolution. An all-zero vector gets scale 1. */
  quantiseInt8(vector: Float32Array): { values: Int8Array; scale: number } {
    const largest = largestAbsoluteComponent(vector);
    const values = new Int8Array(vector.length);
    if (largest === 0) return { values, scale: 1 };
    const scale = LARGEST_INT8_MAGNITUDE / largest;
    for (let position = 0; position < vector.length; position++) {
      // Rounded, since truncation biases toward zero; clamped, since rounding can reach 128 and wrap.
      const quantised = Math.round(vector[position]! * scale);
      values[position] = quantised > LARGEST_INT8_MAGNITUDE
        ? LARGEST_INT8_MAGNITUDE
        : quantised < -LARGEST_INT8_MAGNITUDE
          ? -LARGEST_INT8_MAGNITUDE
          : quantised;
    }
    return { values, scale };
  },

  /** Unscaled; the caller multiplies by the row's stored scale. A length mismatch throws. */
  dotInt8(row: Int8Array, query: Float32Array): number {
    if (row.length !== query.length)
      throw new Error(`a ${row.length}-dimensional row cannot be scored against a ${query.length}-dimensional query.`);
    let total = 0;
    for (let position = 0; position < row.length; position++) total += row[position]! * query[position]!;
    return total;
  },

  /** The positions of the `k` highest scores, best first; ties go to the lower position. */
  topK(scores: Float32Array, k: number): number[] {
    if (k <= 0) return [];
    const positions = Array.from({ length: scores.length }, (_unused, position) => position);
    positions.sort((left, right) => (scores[right]! - scores[left]!) || (left - right));
    return positions.slice(0, Math.min(k, positions.length));
  },
};
