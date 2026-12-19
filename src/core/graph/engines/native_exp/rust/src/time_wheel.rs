pub const WHEEL_SIZE: usize = 2048;
pub const WHEEL_MASK: usize = WHEEL_SIZE - 1;
pub const SHORT_WHEEL_SIZE: usize = 128;
pub const SHORT_WHEEL_MASK: usize = SHORT_WHEEL_SIZE - 1;
pub const INLINE_BUCKET_CAP: usize = 32;

pub struct WheelBucket {
    pub len: u32,
    pub inline: [u32; INLINE_BUCKET_CAP],
    pub spill: Vec<u32>,
}

impl Default for WheelBucket {
    fn default() -> Self {
        WheelBucket {
            len: 0,
            inline: [0; INLINE_BUCKET_CAP],
            spill: Vec::new(),
        }
    }
}

pub struct TimeWheel {
    pub short_buckets: Vec<WheelBucket>,
    pub buckets: Vec<WheelBucket>,
    pub long_active_count: u32,
}

impl TimeWheel {
    pub fn new() -> Self {
        let mut short_buckets = Vec::with_capacity(SHORT_WHEEL_SIZE);
        for _ in 0..SHORT_WHEEL_SIZE {
            short_buckets.push(WheelBucket::default());
        }
        let mut buckets = Vec::with_capacity(WHEEL_SIZE);
        for _ in 0..WHEEL_SIZE {
            buckets.push(WheelBucket::default());
        }
        TimeWheel {
            short_buckets,
            buckets,
            long_active_count: 0,
        }
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        for b in &mut self.short_buckets {
            b.len = 0;
            b.spill.clear();
        }
        for b in &mut self.buckets {
            b.len = 0;
            b.spill.clear();
        }
        self.long_active_count = 0;
    }

    #[inline(always)]
    pub fn has_pending(&self) -> bool {
        self.long_active_count > 0 || self.short_buckets.iter().any(|b| b.len > 0)
    }

    #[inline(always)]
    pub fn total_scheduled(&self) -> u32 {
        let short_sum: u32 = self.short_buckets.iter().map(|b| b.len).sum();
        short_sum + self.long_active_count
    }

    #[inline(always)]
    pub fn schedule_short_raw(&mut self, slot: usize, value: u32) {
        unsafe {
            let b = self.short_buckets.get_unchecked_mut(slot);
            let len = b.len as usize;
            if len < INLINE_BUCKET_CAP {
                *b.inline.get_unchecked_mut(len) = value;
            } else {
                b.spill.push(value);
            }
            b.len = (len + 1) as u32;
        }
    }

    #[inline(always)]
    pub fn schedule_raw(&mut self, slot: usize, value: u32) {
        unsafe {
            let b = self.buckets.get_unchecked_mut(slot);
            let len = b.len as usize;
            if len < INLINE_BUCKET_CAP {
                *b.inline.get_unchecked_mut(len) = value;
            } else {
                b.spill.push(value);
            }
            b.len = (len + 1) as u32;
            self.long_active_count += 1;
        }
    }

    #[inline(always)]
    pub fn schedule_raw_owned_with_delay(
        &mut self,
        tick: u64,
        delay: usize,
        value: u32,
        _owner: u32,
    ) {
        if delay < SHORT_WHEEL_SIZE {
            let slot = ((tick as usize).wrapping_add(delay)) & SHORT_WHEEL_MASK;
            self.schedule_short_raw(slot, value);
        } else {
            let slot = ((tick as usize).wrapping_add(delay)) & WHEEL_MASK;
            self.schedule_raw(slot, value);
        }
    }

    #[inline(always)]
    pub fn schedule_for_path(
        &mut self,
        _path_idx: u32,
        target_idx: u32,
        is_active: bool,
        at_tick: u64,
    ) {
        let slot = (at_tick as usize) & WHEEL_MASK;
        let delta = if is_active { 1u32 } else { 0xFFu32 };
        let value = (target_idx << 8) | delta;
        self.schedule_raw(slot, value);
    }

    #[inline(always)]
    pub fn schedule_active(&mut self, target_idx: u32, is_active: bool, at_tick: u64) {
        self.schedule_for_path(u32::MAX, target_idx, is_active, at_tick);
    }

    #[inline(always)]
    pub fn schedule(&mut self, target_idx: u32, delta: i32, at_tick: u64) {
        self.schedule_active(target_idx, delta > 0, at_tick);
    }

    fn cancel_bucket_targets(b: &mut WheelBucket, targets: &[u32]) -> u32 {
        if b.len == 0 || targets.is_empty() {
            return 0;
        }
        let mut removed = 0u32;

        let mut s = b.spill.len();
        while s > 0 {
            s -= 1;
            let t = b.spill[s] >> 8;
            if targets.contains(&t) {
                b.spill.swap_remove(s);
                b.len -= 1;
                removed += 1;
            }
        }

        let mut inline_len = (b.len as usize).min(INLINE_BUCKET_CAP);
        let mut i = 0;
        while i < inline_len {
            let t = b.inline[i] >> 8;
            if targets.contains(&t) {
                if let Some(sv) = b.spill.pop() {
                    b.inline[i] = sv;
                } else {
                    inline_len -= 1;
                    b.inline[i] = b.inline[inline_len];
                }
                b.len -= 1;
                removed += 1;
            } else {
                i += 1;
            }
        }

        removed
    }

    pub fn cancel_targets(&mut self, targets: &[u32]) {
        if targets.is_empty() {
            return;
        }
        for b in &mut self.short_buckets {
            Self::cancel_bucket_targets(b, targets);
        }
        if self.long_active_count > 0 {
            for b in &mut self.buckets {
                let removed = Self::cancel_bucket_targets(b, targets);
                self.long_active_count -= removed;
            }
        }
    }
}
