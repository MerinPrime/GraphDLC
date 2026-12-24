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

pub const PATH_FLAG_SINGLE: u8 = 1 << 0;
pub const PATH_FLAG_VALID: u8 = 1 << 1;
pub const PATH_FLAG_DETECTOR: u8 = 1 << 2;
pub const PATH_FLAG_ACTIVE: u8 = 1 << 3;

#[repr(C, align(16))]
pub struct PathHot {
    pub last_on_tick: u64,
    pub target_or_start: u32,
    pub delay_or_count: u16,
    pub flags: u8,
    pub _pad: u8,
}

pub struct PathCold {
    pub index: u32,
    pub source_idx: u32,
    pub max_delay: u32,
    pub build_tick: u64,
    pub has_init_state: bool,
    pub entry_nodes: [u32; 4],
    pub entry_nodes_count: u8,
    pub targets_start: u32,
    pub targets_count: u32,
    pub pulses_ptr: *mut (u64, u64),
    pub capacity: u32,
    pub mask: u32,
    pub head: u32,
    pub tail: u32,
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
            targets_start: 0,
            targets_count: 0,
            pulses_ptr: std::ptr::null_mut(),
            capacity: 0,
            mask: 0,
            head: 0,
            tail: 0,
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
        let (target_or_start, delay_or_count, flags) = match single_target {
            Some(pt) if pt.delay <= u16::MAX as u32 => (
                pt.target_node,
                pt.delay as u16,
                PATH_FLAG_VALID | PATH_FLAG_SINGLE,
            ),
            _ => (
                targets_start,
                targets_count.min(u16::MAX as u32) as u16,
                PATH_FLAG_VALID,
            ),
        };
        let hot = PathHot {
            last_on_tick: u64::MAX,
            target_or_start,
            delay_or_count,
            flags,
            _pad: 0,
        };
        let cold = PathCold {
            index,
            source_idx,
            max_delay,
            build_tick: 0,
            has_init_state: false,
            entry_nodes: [0u32; 4],
            entry_nodes_count: 0,
            targets_start,
            targets_count,
            pulses_ptr,
            capacity,
            mask,
            head: 0,
            tail: 0,
            pulses,
            topology: Vec::new(),
            target_leaves: Vec::new(),
        };
        (hot, cold)
    }

    pub fn empty() -> Self {
        PathHot {
            last_on_tick: u64::MAX,
            target_or_start: 0,
            delay_or_count: 0,
            flags: 0,
            _pad: 0,
        }
    }

    #[inline(always)]
    pub fn is_valid(&self) -> bool {
        (self.flags & PATH_FLAG_VALID) != 0
    }

    #[inline(always)]
    pub fn is_detector_entry(&self) -> bool {
        (self.flags & PATH_FLAG_DETECTOR) != 0
    }

    #[inline(always)]
    pub fn set_detector_entry(&mut self, v: bool) {
        if v {
            self.flags |= PATH_FLAG_DETECTOR;
        } else {
            self.flags &= !PATH_FLAG_DETECTOR;
        }
    }

    #[inline(always)]
    pub fn input_active(&self) -> bool {
        (self.flags & PATH_FLAG_ACTIVE) != 0
    }

    #[inline(always)]
    pub fn set_input_active(&mut self, v: bool) {
        if v {
            self.flags |= PATH_FLAG_ACTIVE;
        } else {
            self.flags &= !PATH_FLAG_ACTIVE;
        }
    }

    #[inline(always)]
    pub fn clear(&mut self, cold: &mut PathCold) {
        cold.head = 0;
        cold.tail = 0;
        self.set_input_active(false);
        self.last_on_tick = u64::MAX;
        cold.build_tick = 0;
        cold.has_init_state = false;
        for n in &mut cold.topology {
            n.init_sig = false;
            n.init_last = false;
        }
    }

    #[inline(always)]
    pub fn push_pulse(&mut self, cold: &mut PathCold, start: u64, end: u64) {
        if cold.capacity == 0 || end <= start {
            return;
        }
        let idx = (cold.tail & cold.mask) as usize;
        unsafe {
            *cold.pulses_ptr.add(idx) = (start, end);
        }
        cold.tail = cold.tail.wrapping_add(1);
        if cold.tail.wrapping_sub(cold.head) > cold.capacity {
            cold.head = cold.tail.wrapping_sub(cold.capacity);
        }
    }

    #[inline(always)]
    pub fn record_edge(&mut self, cold: &mut PathCold, tick: u64, is_active: bool) {
        if is_active {
            self.set_input_active(true);
            self.last_on_tick = tick;
        } else {
            self.set_input_active(false);
            if self.last_on_tick != u64::MAX {
                let start = self.last_on_tick;
                let end = tick;
                self.last_on_tick = u64::MAX;
                if end > start {
                    self.push_pulse(cold, start, end);
                }
            }
        }
    }

    #[inline(always)]
    pub fn prune(&mut self, cold: &mut PathCold, tick: u64, max_delay: u32) {
        let threshold = tick.saturating_sub(max_delay as u64 + 1);
        while cold.head != cold.tail {
            let (_, pulse_end) = unsafe { *cold.pulses_ptr.add((cold.head & cold.mask) as usize) };
            if pulse_end <= threshold {
                cold.head = cold.head.wrapping_add(1);
            } else {
                break;
            }
        }
        if cold.head == cold.tail {
            cold.head = 0;
            cold.tail = 0;
        }
    }

    #[inline(always)]
    fn is_post_build_active(
        &mut self,
        cold: &mut PathCold,
        tick: u64,
        input_tick: u64,
        max_delay: u32,
    ) -> bool {
        if self.input_active() && self.last_on_tick != u64::MAX && input_tick >= self.last_on_tick {
            return true;
        }

        self.prune(cold, tick, max_delay);

        let mut i = cold.head;
        while i != cold.tail {
            let idx = (i & cold.mask) as usize;
            let (start, end) = unsafe { *cold.pulses_ptr.add(idx) };
            if input_tick >= start && input_tick < end {
                return true;
            }
            i = i.wrapping_add(1);
        }

        false
    }

    #[inline(always)]
    pub fn is_signal_active_at(&mut self, cold: &mut PathCold, tick: u64, dist: u32) -> bool {
        let dist_u64 = dist as u64;
        if tick < cold.build_tick + dist_u64 {
            return false;
        }
        let input_tick = tick - dist_u64;
        let max_delay = cold.max_delay;
        self.is_post_build_active(cold, tick, input_tick, max_delay)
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
        let max_delay = cold.max_delay;
        self.is_post_build_active(cold, tick, input_tick, max_delay)
    }

    #[inline(always)]
    pub fn has_in_flight(&mut self, cold: &mut PathCold, tick: u64) -> bool {
        let max_d = cold.max_delay as u64;
        if cold.has_init_state && tick <= cold.build_tick + max_d {
            return true;
        }
        if self.input_active() && self.last_on_tick != u64::MAX && tick <= self.last_on_tick + max_d
        {
            return true;
        }
        let max_delay = cold.max_delay;
        self.prune(cold, tick, max_delay);
        cold.head != cold.tail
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
