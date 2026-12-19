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

pub struct PathHot {
    pub last_on_tick: u64,
    pub targets_start: u32,
    pub targets_count: u32,
    pub single_target_node: u32,
    pub single_target_delay: u32,
    pub pulses_ptr: *mut (u64, u64),
    pub capacity: u32,
    pub mask: u32,
    pub head: u32,
    pub tail: u32,
    pub is_detector_entry: bool,
    pub input_active: bool,
}

pub struct PathCold {
    pub index: u32,
    pub source_idx: u32,
    pub max_delay: u32,
    pub build_tick: u64,
    pub has_init_state: bool,
    pub entry_nodes: [u32; 4],
    pub entry_nodes_count: u8,
    pub pulses: Vec<(u64, u64)>,
    pub topology: Vec<PathTopologyNode>,
    pub target_leaves: Vec<u32>,
}

impl PathCold {
    pub fn empty() -> Self {
        PathCold {
            index: 0,
            source_idx: 0,
            max_delay: 0,
            build_tick: 0,
            has_init_state: false,
            entry_nodes: [0u32; 4],
            entry_nodes_count: 0,
            pulses: Vec::new(),
            topology: Vec::new(),
            target_leaves: Vec::new(),
        }
    }
}

impl PathHot {
    pub fn new_pair(
        index: u32,
        source_idx: u32,
        max_delay: u32,
        targets_start: u32,
        targets_count: u32,
        single_target: Option<PathTarget>,
    ) -> (PathHot, PathCold) {
        let capacity = (max_delay as usize + 4).max(16).next_power_of_two() as u32;
        let mask = capacity - 1;
        let mut pulses = vec![(0u64, 0u64); capacity as usize];
        let pulses_ptr = pulses.as_mut_ptr();
        let (single_target_node, single_target_delay) = match single_target {
            Some(pt) => (pt.target_node, pt.delay),
            None => (0, 0),
        };
        let hot = PathHot {
            last_on_tick: u64::MAX,
            targets_start,
            targets_count,
            single_target_node,
            single_target_delay,
            pulses_ptr,
            capacity,
            mask,
            head: 0,
            tail: 0,
            is_detector_entry: false,
            input_active: false,
        };
        let cold = PathCold {
            index,
            source_idx,
            max_delay,
            build_tick: 0,
            has_init_state: false,
            entry_nodes: [0u32; 4],
            entry_nodes_count: 0,
            pulses,
            topology: Vec::new(),
            target_leaves: Vec::new(),
        };
        (hot, cold)
    }

    pub fn empty() -> Self {
        PathHot {
            last_on_tick: u64::MAX,
            targets_start: 0,
            targets_count: 0,
            single_target_node: 0,
            single_target_delay: 0,
            pulses_ptr: std::ptr::null_mut(),
            capacity: 0,
            mask: 0,
            head: 0,
            tail: 0,
            is_detector_entry: false,
            input_active: false,
        }
    }

    #[inline(always)]
    pub fn is_valid(&self) -> bool {
        self.capacity > 0
    }

    #[inline(always)]
    pub fn clear(&mut self, cold: &mut PathCold) {
        self.head = 0;
        self.tail = 0;
        self.input_active = false;
        self.last_on_tick = u64::MAX;
        cold.build_tick = 0;
        cold.has_init_state = false;
        for n in &mut cold.topology {
            n.init_sig = false;
            n.init_last = false;
        }
    }

    #[inline(always)]
    pub fn push_pulse(&mut self, start: u64, end: u64) {
        if self.capacity == 0 || end <= start {
            return;
        }
        let idx = (self.tail & self.mask) as usize;
        unsafe {
            *self.pulses_ptr.add(idx) = (start, end);
        }
        self.tail = self.tail.wrapping_add(1);
        if self.tail.wrapping_sub(self.head) > self.capacity {
            self.head = self.tail.wrapping_sub(self.capacity);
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
                    self.push_pulse(start, end);
                }
            }
        }
    }

    #[inline(always)]
    pub fn prune(&mut self, tick: u64, max_delay: u32) {
        let threshold = tick.saturating_sub(max_delay as u64 + 1);
        while self.head != self.tail {
            let (_, pulse_end) = unsafe { *self.pulses_ptr.add((self.head & self.mask) as usize) };
            if pulse_end <= threshold {
                self.head = self.head.wrapping_add(1);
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
    fn is_post_build_active(&mut self, tick: u64, input_tick: u64, max_delay: u32) -> bool {
        if self.input_active && self.last_on_tick != u64::MAX && input_tick >= self.last_on_tick {
            return true;
        }

        self.prune(tick, max_delay);

        let mut i = self.head;
        while i != self.tail {
            let idx = (i & self.mask) as usize;
            let (start, end) = unsafe { *self.pulses_ptr.add(idx) };
            if input_tick >= start && input_tick < end {
                return true;
            }
            i = i.wrapping_add(1);
        }

        false
    }

    #[inline(always)]
    pub fn is_signal_active_at(&mut self, cold: &PathCold, tick: u64, dist: u32) -> bool {
        let dist_u64 = dist as u64;
        if tick < cold.build_tick + dist_u64 {
            return false;
        }
        let input_tick = tick - dist_u64;
        self.is_post_build_active(tick, input_tick, cold.max_delay)
    }

    #[inline(always)]
    pub fn node_signal_at(
        &mut self,
        cold: &mut PathCold,
        tick: u64,
        dist: u32,
        local_idx: u32,
    ) -> bool {
        if tick < cold.build_tick {
            return if cold.has_init_state {
                cold.topology[local_idx as usize].init_last
            } else {
                false
            };
        }

        let elapsed = tick - cold.build_tick;
        let dist_u64 = dist as u64;
        if elapsed < dist_u64 {
            if !cold.has_init_state {
                return false;
            }
            let mut cur = local_idx as usize;
            if cur >= cold.topology.len() {
                return false;
            }
            for _ in 0..elapsed {
                cur = cold.topology[cur].parent_local_idx as usize;
                if cur >= cold.topology.len() {
                    return false;
                }
            }
            return cold.topology[cur].init_sig;
        }

        if cold.has_init_state && elapsed > cold.max_delay as u64 {
            cold.has_init_state = false;
        }

        let input_tick = tick - dist_u64;
        self.is_post_build_active(tick, input_tick, cold.max_delay)
    }

    #[inline(always)]
    pub fn has_in_flight(&mut self, cold: &PathCold, tick: u64) -> bool {
        let max_d = cold.max_delay as u64;
        if cold.has_init_state && tick <= cold.build_tick + max_d {
            return true;
        }
        if self.input_active && self.last_on_tick != u64::MAX && tick <= self.last_on_tick + max_d {
            return true;
        }
        self.prune(tick, cold.max_delay);
        self.head != self.tail
    }

    #[inline(always)]
    pub fn was_node_active_before(
        &mut self,
        cold: &mut PathCold,
        current_tick: u64,
        dist: u32,
        local_idx: u32,
    ) -> bool {
        if current_tick <= cold.build_tick {
            return if cold.has_init_state {
                cold.topology[local_idx as usize].init_last
            } else {
                false
            };
        }
        self.node_signal_at(cold, current_tick - 1, dist, local_idx)
    }
}
