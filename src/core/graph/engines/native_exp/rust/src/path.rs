#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct PathTarget {
    pub target_node: u32,
    pub delay: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct PathInternalNode {
    pub node_idx: u32,
    pub dist: u32,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct PathTopologyNode {
    pub node_idx: u32,
    pub parent_local_idx: u32,
    pub dist: u32,
    pub init_sig: bool,
    pub init_last: bool,
}

pub struct PathState {
    pub index: u32,
    pub source_idx: u32,
    pub max_delay: u32,
    pub targets_start: u32,
    pub targets_count: u32,

    pub build_tick: u64,
    pub is_detector_entry: bool,
    pub has_init_state: bool,
    pub entry_nodes: [u32; 4],
    pub entry_nodes_count: u8,

    pub input_active: bool,
    pub last_on_tick: u64,

    pub capacity: usize,
    pub mask: usize,
    pub pulses: Vec<(u64, u64)>,
    pub head: usize,
    pub tail: usize,

    pub topology: Vec<PathTopologyNode>,
    pub target_leaves: Vec<u32>,
}

impl PathState {
    pub fn new(
        index: u32,
        source_idx: u32,
        max_delay: u32,
        targets_start: u32,
        targets_count: u32,
    ) -> Self {
        let capacity = (max_delay as usize + 4).max(16).next_power_of_two();
        let mask = capacity - 1;
        PathState {
            index,
            source_idx,
            max_delay,
            targets_start,
            targets_count,
            build_tick: 0,
            is_detector_entry: false,
            has_init_state: false,
            entry_nodes: [0u32; 4],
            entry_nodes_count: 0,
            input_active: false,
            last_on_tick: u64::MAX,
            capacity,
            mask,
            pulses: vec![(0, 0); capacity],
            head: 0,
            tail: 0,
            topology: Vec::new(),
            target_leaves: Vec::new(),
        }
    }

    pub fn empty() -> Self {
        PathState {
            index: 0,
            source_idx: 0,
            max_delay: 0,
            targets_start: 0,
            targets_count: 0,
            build_tick: 0,
            is_detector_entry: false,
            has_init_state: false,
            entry_nodes: [0u32; 4],
            entry_nodes_count: 0,
            input_active: false,
            last_on_tick: u64::MAX,
            capacity: 0,
            mask: 0,
            pulses: Vec::new(),
            head: 0,
            tail: 0,
            topology: Vec::new(),
            target_leaves: Vec::new(),
        }
    }

    #[inline(always)]
    pub fn is_valid(&self) -> bool {
        self.capacity > 0
    }

    #[inline(always)]
    pub fn clear(&mut self) {
        self.head = 0;
        self.tail = 0;
        self.input_active = false;
        self.last_on_tick = u64::MAX;
        self.build_tick = 0;
        self.has_init_state = false;
        for n in &mut self.topology {
            n.init_sig = false;
            n.init_last = false;
        }
    }

    #[inline(always)]
    pub fn push_pulse(&mut self, start: u64, end: u64) {
        if self.capacity == 0 || end <= start {
            return;
        }
        let idx = self.tail & self.mask;
        unsafe {
            *self.pulses.get_unchecked_mut(idx) = (start, end);
        }
        self.tail += 1;
        if self.tail - self.head > self.capacity {
            self.head = self.tail - self.capacity;
        }
    }

    #[inline(always)]
    pub fn record_edge(&mut self, tick: u64, is_active: bool) {
        if is_active {
            self.input_active = true;
            self.last_on_tick = tick;
        } else {
            self.input_active = false;
            if self.last_on_tick != u64::MAX {
                let start = self.last_on_tick;
                let end = tick;
                self.last_on_tick = u64::MAX;
                if end > start {
                    self.prune(tick);
                    self.push_pulse(start, end);
                }
            }
        }
    }

    #[inline(always)]
    pub fn prune(&mut self, tick: u64) {
        let threshold = tick.saturating_sub(self.max_delay as u64 + 1);
        while self.head < self.tail {
            let (_, pulse_end) = unsafe { *self.pulses.get_unchecked(self.head & self.mask) };
            if pulse_end <= threshold {
                self.head += 1;
            } else {
                break;
            }
        }
        if self.head == self.tail {
            self.head = 0;
            self.tail = 0;
        }
    }

    #[inline(always)]
    fn is_post_build_active(&mut self, tick: u64, input_tick: u64) -> bool {
        if self.input_active && self.last_on_tick != u64::MAX && input_tick >= self.last_on_tick {
            return true;
        }

        self.prune(tick);

        let mut i = self.head;
        while i < self.tail {
            let idx = i & self.mask;
            let (start, end) = unsafe { *self.pulses.get_unchecked(idx) };
            if input_tick >= start && input_tick < end {
                return true;
            }
            i += 1;
        }

        false
    }

    #[inline(always)]
    pub fn is_signal_active_at(&mut self, tick: u64, dist: u32) -> bool {
        let dist_u64 = dist as u64;
        if tick < self.build_tick + dist_u64 {
            return false;
        }
        let input_tick = tick - dist_u64;
        self.is_post_build_active(tick, input_tick)
    }

    #[inline(always)]
    pub fn node_signal_at(&mut self, tick: u64, dist: u32, local_idx: u32) -> bool {
        if tick < self.build_tick {
            return if self.has_init_state {
                self.topology[local_idx as usize].init_last
            } else {
                false
            };
        }

        let elapsed = tick - self.build_tick;
        let dist_u64 = dist as u64;
        if elapsed < dist_u64 {
            if !self.has_init_state {
                return false;
            }
            let mut cur = local_idx as usize;
            for _ in 0..elapsed {
                cur = self.topology[cur].parent_local_idx as usize;
            }
            return self.topology[cur].init_sig;
        }

        if self.has_init_state && elapsed > self.max_delay as u64 {
            self.has_init_state = false;
        }

        let input_tick = tick - dist_u64;
        self.is_post_build_active(tick, input_tick)
    }

    #[inline(always)]
    pub fn has_in_flight(&mut self, tick: u64) -> bool {
        let max_d = self.max_delay as u64;
        if self.has_init_state && tick <= self.build_tick + max_d {
            return true;
        }
        if self.input_active && self.last_on_tick != u64::MAX && tick <= self.last_on_tick + max_d {
            return true;
        }
        self.prune(tick);
        self.head < self.tail
    }

    #[inline(always)]
    pub fn was_node_active_before(&mut self, current_tick: u64, dist: u32, local_idx: u32) -> bool {
        if current_tick <= self.build_tick {
            return if self.has_init_state {
                self.topology[local_idx as usize].init_last
            } else {
                false
            };
        }
        self.node_signal_at(current_tick - 1, dist, local_idx)
    }
}
