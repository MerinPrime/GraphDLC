pub const WHEEL_SIZE: usize = 2048;
pub const WHEEL_MASK: usize = WHEEL_SIZE - 1;
pub const INLINE_BUCKET_CAP: usize = 32;

pub struct WheelBucket {
    pub len: u32,
    pub inline: [u32; INLINE_BUCKET_CAP],
    pub inline_owners: [u32; INLINE_BUCKET_CAP],
    pub spill: Vec<u32>,
    pub spill_owners: Vec<u32>,
}

impl Default for WheelBucket {
    fn default() -> Self {
        WheelBucket {
            len: 0,
            inline: [0; INLINE_BUCKET_CAP],
            inline_owners: [u32::MAX; INLINE_BUCKET_CAP],
            spill: Vec::new(),
            spill_owners: Vec::new(),
        }
    }
}

pub struct TimeWheel {
    pub buckets: Vec<WheelBucket>,
}

impl TimeWheel {
    pub fn new() -> Self {
        let mut buckets = Vec::with_capacity(WHEEL_SIZE);
        for _ in 0..WHEEL_SIZE {
            buckets.push(WheelBucket::default());
        }
        TimeWheel { buckets }
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        for b in &mut self.buckets {
            b.len = 0;
            b.spill.clear();
            b.spill_owners.clear();
        }
    }

    #[inline(always)]
    pub fn has_pending(&self) -> bool {
        self.buckets.iter().any(|b| b.len > 0)
    }

    #[inline(always)]
    pub fn total_scheduled(&self) -> u32 {
        self.buckets.iter().map(|b| b.len).sum()
    }

    #[inline(always)]
    pub fn schedule_raw_owned(&mut self, slot: usize, value: u32, owner: u32) {
        unsafe {
            let b = self.buckets.get_unchecked_mut(slot);
            let len = b.len as usize;
            if len < INLINE_BUCKET_CAP {
                *b.inline.get_unchecked_mut(len) = value;
                *b.inline_owners.get_unchecked_mut(len) = owner;
            } else {
                b.spill.push(value);
                b.spill_owners.push(owner);
            }
            b.len = (len + 1) as u32;
        }
    }

    #[inline(always)]
    pub fn schedule_raw(&mut self, slot: usize, value: u32) {
        self.schedule_raw_owned(slot, value, u32::MAX);
    }

    #[inline(always)]
    pub fn schedule_for_path(
        &mut self,
        path_idx: u32,
        target_idx: u32,
        is_active: bool,
        at_tick: u64,
    ) {
        let slot = (at_tick as usize) & WHEEL_MASK;
        let delta = if is_active { 1u32 } else { 0xFFu32 };
        let value = (target_idx << 8) | delta;
        self.schedule_raw_owned(slot, value, path_idx);
    }

    #[inline(always)]
    pub fn schedule_active(&mut self, target_idx: u32, is_active: bool, at_tick: u64) {
        self.schedule_for_path(u32::MAX, target_idx, is_active, at_tick);
    }

    #[inline(always)]
    pub fn schedule(&mut self, target_idx: u32, delta: i32, at_tick: u64) {
        self.schedule_active(target_idx, delta > 0, at_tick);
    }

    pub fn cancel_all_for_path(&mut self, path_idx: u32) {
        for b in &mut self.buckets {
            if b.len == 0 {
                continue;
            }

            let mut s = b.spill.len();
            while s > 0 {
                s -= 1;
                if b.spill_owners[s] == path_idx {
                    b.spill.swap_remove(s);
                    b.spill_owners.swap_remove(s);
                    b.len -= 1;
                }
            }

            let mut inline_len = (b.len as usize).min(INLINE_BUCKET_CAP);
            let mut i = 0;
            while i < inline_len {
                if b.inline_owners[i] == path_idx {
                    if let (Some(sv), Some(so)) = (b.spill.pop(), b.spill_owners.pop()) {
                        b.inline[i] = sv;
                        b.inline_owners[i] = so;
                    } else {
                        inline_len -= 1;
                        b.inline[i] = b.inline[inline_len];
                        b.inline_owners[i] = b.inline_owners[inline_len];
                    }
                    b.len -= 1;
                } else {
                    i += 1;
                }
            }
        }
    }
}
