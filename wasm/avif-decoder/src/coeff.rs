use crate::symbol::{Decode, Symbols};

#[derive(Clone, Copy)]
struct Bank {
    offset: usize,
    contexts: usize,
    length: usize,
}
include!(concat!(env!("OUT_DIR"), "/coefficient_tables.rs"));

impl Bank {
    #[inline]
    fn select<'a>(
        self,
        tables: &'a mut [u16],
        plane: usize,
        context: usize,
    ) -> Decode<&'a mut [u16]> {
        if plane > 1 || context >= self.contexts {
            return Err(());
        }
        let start = self.offset + (plane * self.contexts + context) * self.length;
        tables.get_mut(start..start + self.length).ok_or(())
    }
}

const PITCH: usize = 36;

// Diagonal scans traverse short-wide rectangles from bottom to top and
// tall-narrow rectangles from right to left. Square scans alternate.
const fn diagonal<const N: usize>(width: usize, height: usize) -> [u16; N] {
    let mut scan = [0; N];
    let mut i = 0;
    let mut d: usize = 0;
    while d < width + height - 1 {
        let lo = d.saturating_sub(height - 1);
        let hi = if d < width { d } else { width - 1 };
        let mut k = 0;
        while k <= hi - lo {
            let x = if width < height || (width == height && d & 1 != 0) {
                hi - k
            } else {
                lo + k
            };
            scan[i] = ((d - x) * width + x) as u16;
            i += 1;
            k += 1;
        }
        d += 1;
    }
    scan
}

fn scan(width: usize, height: usize) -> Decode<&'static [u16]> {
    macro_rules! shapes {
        ($(($w:literal,$h:literal)),*) => {
            match (width, height) {
                $(($w,$h) => Ok(&const { diagonal::<{$w*$h}>($w,$h) }),)*
                _ => Err(()),
            }
        }
    }
    shapes!(
        (4, 4),
        (4, 8),
        (8, 4),
        (8, 8),
        (4, 16),
        (16, 4),
        (8, 16),
        (16, 8),
        (16, 16),
        (8, 32),
        (32, 8),
        (16, 32),
        (32, 16),
        (32, 32)
    )
}

pub struct Coefficients {
    tables: [u16; CDF_WORDS],
    dc_sign: [[[u16; 3]; 3]; 2],
    levels: [u8; PITCH * 36],
}

pub struct CoeffResult {
    pub level: u8,
    pub dc: u8,
    pub active_rows: usize,
}

impl Coefficients {
    pub const fn new() -> Self {
        Self {
            tables: [0; CDF_WORDS],
            dc_sign: [[[0; 3]; 3]; 2],
            levels: [0; PITCH * 36],
        }
    }

    pub fn reset(&mut self, q: usize) -> Decode<()> {
        self.tables.copy_from_slice(DEFAULTS.get(q).ok_or(())?);
        self.dc_sign = [
            [[16000, 32768, 0], [13056, 32768, 0], [18816, 32768, 0]],
            [[15232, 32768, 0], [12928, 32768, 0], [17280, 32768, 0]],
        ];
        self.levels.fill(0);
        Ok(())
    }

    pub fn read(
        &mut self,
        symbols: &mut Symbols,
        data: &[u8],
        plane: usize,
        width: usize,
        height: usize,
        tx: usize,
        sign_context: usize,
        out: &mut [i32],
    ) -> Decode<CoeffResult> {
        if plane > 2
            || sign_context > 2
            || tx > 15
            || !matches!(width, 4 | 8 | 16 | 32 | 64)
            || !matches!(height, 4 | 8 | 16 | 32 | 64)
            || out.len() < width * height
        {
            return Err(());
        }
        let w = width.min(32);
        let h = height.min(32);
        let area = w * h;
        let class = match tx {
            11 | 13 | 15 => 1,
            10 | 12 | 14 => 2,
            _ => 0,
        };
        let diagonal = scan(w, h)?;
        let plane = usize::from(plane != 0);
        let size = (width.ilog2() + height.ilog2() - 3) as usize / 2;
        let point = EOB[area.ilog2() as usize - 4].select(
            &mut self.tables,
            plane,
            usize::from(area < 512 && class != 0),
        )?;
        let point = symbols.symbol(data, point)? + 1;
        let eob = if point < 3 {
            point
        } else {
            let bits = point - 3;
            let high = symbols.symbol(data, EXTRA[size].select(&mut self.tables, plane, bits)?)?;
            (1 << (bits + 1)) + 1 + (high << bits) + symbols.literal(data, bits)?
        };
        if eob > area {
            return Err(());
        }
        let position = |i: usize| -> usize {
            match class {
                1 => (i % h) * w + i / h,
                2 => i,
                _ => usize::from(diagonal[i]),
            }
        };
        let levels = &mut self.levels;
        for i in (0..eob).rev() {
            let pos = position(i);
            let x = pos % w;
            let y = pos / w;
            let site = y * PITCH + x;
            let mut level = if i + 1 == eob {
                let context = if i == 0 {
                    0
                } else if i <= area / 8 {
                    1
                } else if i <= area / 4 {
                    2
                } else {
                    3
                };
                1 + symbols.symbol(
                    data,
                    BASE_EOB[size].select(&mut self.tables, plane, context)?,
                )?
            } else {
                let context = if class == 0 && pos == 0 {
                    0
                } else {
                    let (offset, extra) = if class == 0 {
                        let offset = if width < height && y < 2 {
                            11
                        } else if width > height && x < 2 {
                            16
                        } else if x + y == 1 {
                            1
                        } else if x + y < 4 {
                            6
                        } else {
                            21
                        };
                        (
                            offset,
                            levels[site + PITCH + 1].min(3)
                                + levels[site + 2].min(3)
                                + levels[site + 2 * PITCH].min(3),
                        )
                    } else {
                        let (s, d) = if class == 1 { (1, x) } else { (PITCH, y) };
                        (
                            26 + 5 * d.min(2),
                            levels[site + 2 * s].min(3)
                                + levels[site + 3 * s].min(3)
                                + levels[site + 4 * s].min(3),
                        )
                    };
                    let sum = levels[site + 1].min(3) + levels[site + PITCH].min(3) + extra;
                    offset + usize::from(sum.div_ceil(2).min(4))
                };
                symbols.symbol(data, BASE[size].select(&mut self.tables, plane, context)?)?
            };
            if level > 2 {
                let (third, near) = match class {
                    0 => (PITCH + 1, x < 2 && y < 2),
                    1 => (2, x == 0),
                    _ => (2 * PITCH, y == 0),
                };
                let sum = levels[site + 1] + levels[site + PITCH] + levels[site + third];
                let context = usize::from(sum.div_ceil(2).min(6))
                    + if pos == 0 {
                        0
                    } else if near {
                        7
                    } else {
                        14
                    };
                let cdf = RANGE[size.min(3)].select(&mut self.tables, plane, context)?;
                for _ in 0..4 {
                    let extra = symbols.symbol(data, cdf)?;
                    level += extra;
                    if extra < 3 {
                        break;
                    }
                }
            }
            levels[site] = level as u8;
        }
        let mut dc = 0;
        let mut level = 0;
        let mut active_rows = 1;
        for i in 0..eob {
            let pos = position(i);
            let row = pos / w;
            let x = pos % w;
            let mut magnitude = usize::from(core::mem::take(&mut levels[row * PITCH + x]));
            if magnitude == 0 {
                continue;
            }
            let sign = if i == 0 {
                symbols.symbol(data, &mut self.dc_sign[plane][sign_context])?
            } else {
                symbols.bit(data)?
            };
            if magnitude > 14 {
                let mut length = 0;
                while symbols.bit(data)? == 0 {
                    length += 1;
                    if length >= 20 {
                        return Err(());
                    }
                }
                magnitude = 14 + (1 << length) + symbols.literal(data, length)?;
            }
            level = (level + magnitude).min(63);
            if pos == 0 {
                dc = if sign == 0 { 2 } else { 1 };
            }
            active_rows = active_rows.max(row + 1);
            out[row * width + x] = if sign == 0 {
                magnitude as i32
            } else {
                -(magnitude as i32)
            };
        }
        Ok(CoeffResult {
            dc,
            level: level as u8,
            active_rows,
        })
    }
}
