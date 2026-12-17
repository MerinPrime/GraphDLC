pub struct CycleState {
    pub cycle_idx: u32,
    pub length: u32,
    pub words_ptr: *mut u32,
    pub last_tick: u64,
    pub tick_mod: u32,
    pub state: Vec<u32>,
    pub chunks: Vec<u32>,
}

impl CycleState {
    pub fn new(cycle_idx: u32, length: u32) -> Self {
        let num_words = (length + 31) >> 5;
        let mut state = vec![0; num_words as usize];
        let words_ptr = state.as_mut_ptr();
        CycleState {
            cycle_idx,
            length,
            words_ptr,
            last_tick: 0,
            tick_mod: 0,
            state,
            chunks: Vec::new(),
        }
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        self.state.fill(0);
        self.last_tick = 0;
        self.tick_mod = 0;
    }

    #[inline(always)]
    fn pos_fast(&mut self, tick: u64, offset: u32) -> usize {
        if tick != self.last_tick {
            if tick == self.last_tick + 1 {
                let mut m = self.tick_mod + 1;
                if m == self.length {
                    m = 0;
                }
                self.tick_mod = m;
            } else {
                self.tick_mod = (tick % (self.length as u64)) as u32;
            }
            self.last_tick = tick;
        }
        let mut pos = self.tick_mod + offset;
        if pos >= self.length {
            pos -= self.length;
        }
        pos as usize
    }

    #[inline(always)]
    pub fn get_bit(&self, tick: u64, offset: u32) -> bool {
        let pos = ((tick + offset as u64) % (self.length as u64)) as usize;
        let word = pos >> 5;
        let mask = 1 << (pos & 31);
        unsafe { (*self.words_ptr.add(word) & mask) != 0 }
    }

    #[inline(always)]
    pub fn get_bit_fast(&mut self, tick: u64, offset: u32) -> bool {
        let pos = self.pos_fast(tick, offset);
        let word = pos >> 5;
        let mask = 1 << (pos & 31);
        unsafe { (*self.words_ptr.add(word) & mask) != 0 }
    }

    #[inline(always)]
    pub fn write_bit(&mut self, tick: u64, offset: u32) {
        let pos = self.pos_fast(tick, offset);
        let word = pos >> 5;
        let mask = 1 << (pos & 31);
        unsafe {
            *self.words_ptr.add(word) |= mask;
        }
    }

    #[inline(always)]
    pub fn clear_bit(&mut self, tick: u64, offset: u32) {
        let pos = self.pos_fast(tick, offset);
        let word = pos >> 5;
        let mask = 1 << (pos & 31);
        unsafe {
            *self.words_ptr.add(word) &= !mask;
        }
    }

    #[inline(always)]
    pub fn xor_bit(&mut self, tick: u64, offset: u32) {
        let pos = self.pos_fast(tick, offset);
        let word = pos >> 5;
        let mask = 1 << (pos & 31);
        unsafe {
            *self.words_ptr.add(word) ^= mask;
        }
    }
}
