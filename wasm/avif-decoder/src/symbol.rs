// AV1 section 8.2, arithmetic decoding. The upper half of the window holds
// the arithmetic value. The low half holds upcoming inverted bits.
#[derive(Default)]
pub struct Symbols {
    range: u32,
    window: u32,
    buffered: i32,
    next: usize,
    remaining: i32,
    update: bool,
}

pub type Decode<T> = Result<T, ()>;

impl Symbols {
    pub fn new(data: &[u8], update: bool) -> Decode<Self> {
        if data.is_empty() || data.len() > i32::MAX as usize / 8 {
            return Err(());
        }

        // The first 15 bits seed the value, leaving one bit of lookahead.
        let prefix = u16::from_be_bytes([data[0], data.get(1).copied().unwrap_or(0)]);
        Ok(Self {
            range: 32768,
            window: u32::from(!prefix) << 15,
            buffered: 1,
            next: 2,
            remaining: (data.len() * 8) as i32 - 15,
            update,
        })
    }

    #[inline]
    fn normalize(&mut self, data: &[u8]) -> Decode<()> {
        if self.range >= 32768 {
            return Ok(());
        }
        if self.range == 0 {
            return Err(());
        }
        let shift = self.range.leading_zeros() - 16;
        self.remaining -= shift as i32;
        if self.remaining < -14 {
            return Err(());
        }
        self.range <<= shift;
        self.window <<= shift;
        self.buffered -= shift as i32;
        if self.buffered < 0 {
            // One shift consumes at most 15 bits. The checked remaining
            // count above still bounds implicit padding to 14 bits.
            let hi = data.get(self.next).copied().unwrap_or(0);
            let lo = data.get(self.next + 1).copied().unwrap_or(0);
            let word = u16::from_be_bytes([hi, lo]);
            self.window |= u32::from(!word) << (-self.buffered);
            self.next += 2;
            self.buffered += 16;
        }
        Ok(())
    }

    #[inline]
    pub fn bit(&mut self, data: &[u8]) -> Decode<usize> {
        let split = ((self.range >> 8) << 7) + 4;
        if (self.window >> 16) < split {
            self.range = split;
            self.normalize(data)?;
            Ok(1)
        } else {
            self.window -= split << 16;
            self.range -= split;
            self.normalize(data)?;
            Ok(0)
        }
    }

    pub fn literal(&mut self, data: &[u8], bits: usize) -> Decode<usize> {
        if bits > 32 {
            return Err(());
        }
        let mut value = 0;
        for _ in 0..bits {
            value = (value << 1) | self.bit(data)?;
        }
        Ok(value)
    }

    // Only codec-owned CDFs reach this function. Their monotone starting
    // distributions and the two adaptation loops preserve a nonempty interval.
    #[inline]
    pub fn symbol(&mut self, data: &[u8], cdf: &mut [u16]) -> Decode<usize> {
        let (count, thresholds) = cdf.split_last_mut().ok_or(())?;
        let n = thresholds.len();
        let mut previous = self.range;
        for (i, &threshold) in thresholds.iter().enumerate() {
            let probability = (32768 - u32::from(threshold)) >> 6;
            let split = ((self.range >> 8) * probability >> 1) + 4 * (n - 1 - i) as u32;
            if (self.window >> 16) >= split {
                self.window -= split << 16;
                self.range = previous - split;
                self.normalize(data)?;
                if self.update {
                    let rate = 3
                        + usize::from(*count > 15)
                        + usize::from(*count > 31)
                        + if n < 4 { 1 } else { 2 };
                    let (lower, upper) = thresholds[..n - 1].split_at_mut(i);
                    for p in lower {
                        *p -= *p >> rate;
                    }
                    for p in upper {
                        *p += (32768 - *p) >> rate;
                    }
                    *count = (*count + 1).min(32);
                }
                return Ok(i);
            }
            previous = split;
        }
        Err(())
    }

    pub fn finish(&self, data: &[u8]) -> Decode<()> {
        if self.remaining < -14 {
            return Err(());
        }
        // Undo the initial 15-bit read to locate the trailing one. The
        // signed budget accounts for any implicit bits at the tile end.
        let trailing = (data.len() * 8)
            .checked_sub((self.remaining + 15) as usize)
            .ok_or(())?;
        let byte = trailing >> 3;
        let mask = 0x80_u8 >> (trailing & 7);
        let tail = data.get(byte..).ok_or(())?;
        if tail
            .first()
            .is_some_and(|v| v & (mask | (mask - 1)) == mask)
            && tail[1..].iter().all(|&v| v == 0)
        {
            Ok(())
        } else {
            Err(())
        }
    }
}
