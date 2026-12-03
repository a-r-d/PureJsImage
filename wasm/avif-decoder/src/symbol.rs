// AV1 section 8.2, arithmetic decoding. The position counts physical bits;
// normalization may consume up to fourteen implicit zero bits at tile end.
#[derive(Default)]
pub struct Symbols {
    range: u32,
    value: u32,
    position: usize,
    remaining: i32,
    update: bool,
}

pub type Decode<T> = Result<T, ()>;

impl Symbols {
    pub fn new(data: &[u8], update: bool) -> Decode<Self> {
        if data.is_empty() || data.len() > i32::MAX as usize / 8 {
            return Err(());
        }
        let bits = (data.len() * 8).min(15);
        let prefix = (u32::from(data[0]) << 8) | u32::from(data.get(1).copied().unwrap_or(0));
        Ok(Self {
            range: 32768,
            value: 32767 ^ (prefix >> 1),
            position: bits,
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
        let bits = shift.min(self.remaining.max(0) as u32);
        let mut next = 0;
        if bits != 0 {
            let byte = self.position >> 3;
            let offset = self.position & 7;
            // At most 15 bits starting at any bit in the first byte. The
            // physical bit budget decides how many bytes of this window matter.
            let first = u32::from(*data.get(byte).ok_or(())?);
            let second = u32::from(data.get(byte + 1).copied().unwrap_or(0));
            let third = u32::from(data.get(byte + 2).copied().unwrap_or(0));
            let word = (first << 16) | (second << 8) | third;
            next = (word >> (24 - offset - bits as usize)) & ((1 << bits) - 1);
            self.position += bits as usize;
        }
        self.remaining -= shift as i32;
        if self.remaining < -14 {
            return Err(());
        }
        self.range <<= shift;
        self.value = (((self.value + 1) << shift) - 1) ^ (next << (shift - bits));
        Ok(())
    }

    #[inline]
    pub fn bit(&mut self, data: &[u8]) -> Decode<usize> {
        let split = ((self.range >> 8) << 7) + 4;
        if self.value < split {
            self.range = split;
            self.normalize(data)?;
            Ok(1)
        } else {
            self.value -= split;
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
            if self.value >= split {
                self.value -= split;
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
        let trailing = self
            .position
            .checked_sub((self.remaining + 15).min(15) as usize)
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
