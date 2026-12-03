fn dct<const BITS: usize, const LIMIT: i32>(values: &mut [Lane; 64]) {
    if BITS == 6 {
        for index in 0..16 {
            butterfly(
                values,
                32 + index,
                63 - index,
                63 - 4 * reverse(index, 4),
                false,
            );
        }
    }
    if BITS >= 5 {
        for index in 0..8 {
            butterfly(
                values,
                16 + index,
                31 - index,
                6 + (reverse(7 - index, 3) << 3),
                false,
            );
        }
    }
    if BITS == 6 {
        for index in 0..16 {
            hadamard::<LIMIT>(values, 32 + 2 * index, 33 + 2 * index, (index & 1) == 1);
        }
    }
    if BITS >= 4 {
        for index in 0..4 {
            butterfly(
                values,
                8 + index,
                15 - index,
                12 + (reverse(3 - index, 2) << 4),
                false,
            );
        }
    }
    if BITS >= 5 {
        for index in 0..8 {
            hadamard::<LIMIT>(values, 16 + 2 * index, 17 + 2 * index, (index & 1) == 1);
        }
    }
    if BITS == 6 {
        for index in 0..4 {
            for inner in 0..2 {
                butterfly(
                    values,
                    62 - index * 4 - inner,
                    33 + index * 4 + inner,
                    60 - 16 * reverse(index, 2) + (inner << 6),
                    true,
                );
            }
        }
    }
    if BITS >= 3 {
        butterfly(values, 4, 7, 56, false);
        butterfly(values, 5, 6, 24, false);
    }
    if BITS >= 4 {
        for index in 0..4 {
            hadamard::<LIMIT>(values, 8 + 2 * index, 9 + 2 * index, (index & 1) == 1);
        }
    }
    if BITS >= 5 {
        for index in 0..2 {
            for inner in 0..2 {
                butterfly(
                    values,
                    30 - 4 * index - inner,
                    17 + 4 * index + inner,
                    24 + (inner << 6) + ((1 - index) << 5),
                    true,
                );
            }
        }
    }
    if BITS == 6 {
        for index in 0..8 {
            for inner in 0..2 {
                hadamard::<LIMIT>(
                    values,
                    32 + index * 4 + inner,
                    35 + index * 4 - inner,
                    (index & 1) == 1,
                );
            }
        }
    }
    butterfly(values, 0, 1, 32, true);
    butterfly(values, 2, 3, 48, false);
    if BITS >= 3 {
        hadamard::<LIMIT>(values, 4, 5, false);
        hadamard::<LIMIT>(values, 6, 7, true);
    }
    if BITS >= 4 {
        butterfly(values, 14, 9, 48, true);
        butterfly(values, 13, 10, 112, true);
    }
    if BITS >= 5 {
        for index in 0..4 {
            for inner in 0..2 {
                hadamard::<LIMIT>(
                    values,
                    16 + 4 * index + inner,
                    19 + 4 * index - inner,
                    (index & 1) == 1,
                );
            }
        }
    }
    if BITS == 6 {
        for index in 0..2 {
            for inner in 0..4 {
                butterfly(
                    values,
                    61 - index * 8 - inner,
                    34 + index * 8 + inner,
                    56 - index * 32 + ((inner >> 1) << 6),
                    true,
                );
            }
        }
    }
    hadamard::<LIMIT>(values, 0, 3, false);
    hadamard::<LIMIT>(values, 1, 2, false);
    if BITS >= 3 {
        butterfly(values, 6, 5, 32, true);
        if BITS >= 4 {
            for index in 0..2 {
                for inner in 0..2 {
                    hadamard::<LIMIT>(
                        values,
                        8 + 4 * index + inner,
                        11 + 4 * index - inner,
                        index == 1,
                    );
                }
            }
        }
        if BITS >= 5 {
            for index in 0..4 {
                butterfly(
                    values,
                    29 - index,
                    18 + index,
                    48 + ((index >> 1) << 6),
                    true,
                );
            }
        }
        if BITS == 6 {
            for index in 0..4 {
                for inner in 0..4 {
                    hadamard::<LIMIT>(
                        values,
                        32 + index * 8 + inner,
                        39 + index * 8 - inner,
                        (index & 1) == 1,
                    );
                }
            }
        }
        for index in 0..4 {
            hadamard::<LIMIT>(values, index, 7 - index, false);
        }
    }
    if BITS >= 4 {
        butterfly(values, 13, 10, 32, true);
        butterfly(values, 12, 11, 32, true);
        if BITS >= 5 {
            for index in 0..2 {
                for inner in 0..4 {
                    hadamard::<LIMIT>(
                        values,
                        16 + index * 8 + inner,
                        23 + index * 8 - inner,
                        index == 1,
                    );
                }
            }
        }
        if BITS == 6 {
            for index in 0..8 {
                butterfly(
                    values,
                    59 - index,
                    36 + index,
                    if index < 4 { 48 } else { 112 },
                    true,
                );
            }
        }
        for index in 0..8 {
            hadamard::<LIMIT>(values, index, 15 - index, false);
        }
    }
    if BITS >= 5 {
        for index in 0..4 {
            butterfly(values, 27 - index, 20 + index, 32, true);
        }
        if BITS == 6 {
            for index in 0..8 {
                hadamard::<LIMIT>(values, 32 + index, 47 - index, false);
                hadamard::<LIMIT>(values, 48 + index, 63 - index, true);
            }
        }
        for index in 0..16 {
            hadamard::<LIMIT>(values, index, 31 - index, false);
        }
    }
    if BITS == 6 {
        for index in 0..8 {
            butterfly(values, 55 - index, 40 + index, 32, true);
        }
        for index in 0..32 {
            hadamard::<LIMIT>(values, index, 63 - index, false);
        }
    }
}
fn adst8<const LIMIT: i32>(values: &mut [Lane; 64]) {
    for index in 0..4 {
        butterfly(values, 2 * index, 2 * index + 1, 60 - 16 * index, true);
    }
    for index in 0..4 {
        hadamard::<LIMIT>(values, index, 4 + index, false);
    }
    butterfly(values, 4, 5, 48, true);
    butterfly(values, 7, 6, 16, true);
    for index in 0..2 {
        hadamard::<LIMIT>(values, index, 2 + index, false);
        hadamard::<LIMIT>(values, 4 + index, 6 + index, false);
    }
    butterfly(values, 2, 3, 32, true);
    butterfly(values, 6, 7, 32, true);
}
fn adst16<const LIMIT: i32>(values: &mut [Lane; 64]) {
    for index in 0..8 {
        butterfly(values, 2 * index, 2 * index + 1, 62 - 8 * index, true);
    }
    for index in 0..8 {
        hadamard::<LIMIT>(values, index, 8 + index, false);
    }
    for index in 0..2 {
        butterfly(values, 8 + 2 * index, 9 + 2 * index, 56 - 32 * index, true);
        butterfly(values, 13 + 2 * index, 12 + 2 * index, 8 + 32 * index, true);
    }
    for index in 0..4 {
        for group in 0..2 {
            hadamard::<LIMIT>(values, 8 * group + index, 4 + 8 * group + index, false);
        }
    }
    for index in 0..2 {
        for group in 0..2 {
            butterfly(
                values,
                4 + 8 * group + 3 * index,
                5 + 8 * group + index,
                48 - 32 * index,
                true,
            );
        }
    }
    for index in 0..2 {
        for group in 0..4 {
            hadamard::<LIMIT>(values, 4 * group + index, 2 + 4 * group + index, false);
        }
    }
    for index in 0..4 {
        butterfly(values, 2 + 4 * index, 3 + 4 * index, 32, true);
    }
}
