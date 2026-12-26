use crate::chunk::Chunk;
use crate::consts::*;
use crate::cycle::CycleState;
use crate::node::Node;
use crate::path::{
    PathCold, PathHot, PathInternalNode, PathTarget, PathTopologyNode, PATH_FLAG_ACTIVE,
    PATH_FLAG_DETECTOR, PATH_FLAG_SINGLE,
};
use crate::rng::random_bool;
use crate::time_wheel::{
    TimeWheel, WheelBucket, INLINE_BUCKET_CAP, SHORT_WHEEL_MASK, SHORT_WHEEL_SIZE, WHEEL_MASK,
    WHEEL_SIZE,
};
use std::collections::{HashMap, HashSet};

const REQUEUE_MASK: u8 =
    FLAG_IS_UPDATED | FLAG_IS_ADDITIONAL_UPDATE | FLAG_IS_READ_HEAD | FLAG_IS_REQUEUE_TYPE;

const CYCLE_HEAD_FLAG_DEFER: u8 = 0x80;
const CYCLE_HEAD_TYPE_MASK: u8 = 0x7F;

const fn build_state_lut() -> [u8; 16384] {
    let mut lut = [NODE_SIGNAL_NONE; 16384];
    let mut t = 0usize;
    while t < 16 {
        let mut sig = 0usize;
        while sig < 4 {
            let mut sc = 0usize;
            while sc < 16 {
                let cat = if sc == 0 {
                    0
                } else if sc == 1 {
                    1
                } else if (sc & 1) == 0 {
                    2
                } else {
                    3
                };
                let type_and_sig = t | (sig << 8);
                let idx = (type_and_sig << 4) | sc;
                let sig_u8 = sig as u8;
                lut[idx] = match t as u8 {
                    NODE_TYPE_PATH
                    | NODE_TYPE_BLOCKER
                    | NODE_TYPE_DETECTOR
                    | NODE_TYPE_DIRECTIONAL_BUTTON => {
                        if cat > 0 {
                            NODE_SIGNAL_ACTIVE
                        } else {
                            NODE_SIGNAL_NONE
                        }
                    }
                    NODE_TYPE_SOURCE => NODE_SIGNAL_ACTIVE,
                    NODE_TYPE_LOGIC_NOT => {
                        if cat == 0 {
                            NODE_SIGNAL_ACTIVE
                        } else {
                            NODE_SIGNAL_NONE
                        }
                    }
                    NODE_TYPE_LOGIC_AND => {
                        if cat >= 2 {
                            NODE_SIGNAL_ACTIVE
                        } else {
                            NODE_SIGNAL_NONE
                        }
                    }
                    NODE_TYPE_LOGIC_XOR => {
                        if (cat & 1) == 1 {
                            NODE_SIGNAL_ACTIVE
                        } else {
                            NODE_SIGNAL_NONE
                        }
                    }
                    NODE_TYPE_DELAY => {
                        if sig_u8 == NODE_SIGNAL_PENDING {
                            NODE_SIGNAL_ACTIVE
                        } else if cat > 0 {
                            if sig_u8 == NODE_SIGNAL_NONE {
                                NODE_SIGNAL_PENDING
                            } else {
                                sig_u8
                            }
                        } else {
                            NODE_SIGNAL_NONE
                        }
                    }
                    NODE_TYPE_IMPULSE => {
                        if sig_u8 == NODE_SIGNAL_NONE {
                            NODE_SIGNAL_ACTIVE
                        } else {
                            NODE_SIGNAL_PENDING
                        }
                    }
                    NODE_TYPE_LATCH => {
                        if cat >= 2 {
                            NODE_SIGNAL_ACTIVE
                        } else if cat == 1 {
                            NODE_SIGNAL_NONE
                        } else {
                            sig_u8
                        }
                    }
                    NODE_TYPE_FLIP_FLOP => {
                        if cat > 0 {
                            if sig_u8 == NODE_SIGNAL_ACTIVE {
                                NODE_SIGNAL_NONE
                            } else {
                                NODE_SIGNAL_ACTIVE
                            }
                        } else {
                            sig_u8
                        }
                    }
                    _ => NODE_SIGNAL_NONE,
                };
                sc += 1;
            }
            sig += 1;
        }
        t += 1;
    }
    lut
}

static STATE_LUT: [u8; 16384] = build_state_lut();

#[derive(Clone, Copy)]
pub struct NodeCold {
    pub chunk_idx: u32,
    pub pos_hash: u32,
    pub cycle_idx: u32,
    pub cycle_offset: u32,
    pub blocked_link: u32,
    pub detectors: [u32; 4],
    pub head_type: u8,
    pub is_in_cycle: bool,
    pub is_entry_point: bool,
    pub is_in_path: bool,
    pub path_idx: u32,
    pub path_distance: u32,
    pub path_local_idx: u32,
}

pub const DEFAULT_NODE_COLD: NodeCold = NodeCold {
    chunk_idx: 0,
    pos_hash: 0,
    cycle_idx: 0,
    cycle_offset: 0,
    blocked_link: u32::MAX,
    detectors: [0u32; 4],
    head_type: 0,
    is_in_cycle: false,
    is_entry_point: false,
    is_in_path: false,
    path_idx: u32::MAX,
    path_distance: 0,
    path_local_idx: 0,
};

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct DebugActiveNodesStats {
    pub ticks_count: f64,

    pub total_active_nodes: f64,
    pub last_tick_active_nodes: f64,
    pub max_active_nodes: f64,

    pub total_changed_nodes: f64,
    pub last_tick_changed_nodes: f64,
    pub max_changed_nodes: f64,

    pub total_skipped_nodes: f64,
    pub last_tick_skipped_nodes: f64,

    pub total_read_heads: f64,
    pub last_tick_read_heads: f64,

    pub total_write_heads: f64,
    pub last_tick_write_heads: f64,

    pub total_clear_heads: f64,
    pub last_tick_clear_heads: f64,

    pub total_xor_write_heads: f64,
    pub last_tick_xor_write_heads: f64,

    pub time_wheel_events_scheduled: f64,
    pub total_time_wheel_events: f64,
    pub last_tick_time_wheel_events: f64,
    pub max_time_wheel_events: f64,
}

pub struct GraphState {
    pub nodes: Vec<Node>,
    pub node_links: Vec<[u32; 4]>,
    pub node_paths: Vec<[u32; 8]>,
    pub node_paths_count: Vec<u8>,
    pub cold_nodes: Vec<NodeCold>,
    pub chunks: Vec<Chunk>,
    pub changed_nodes: Vec<u32>,
    pub temp_changed_nodes: Vec<u32>,
    pub cycles: Vec<Option<CycleState>>,
    pub has_paths: bool,
    pub paths: Vec<PathHot>,
    pub paths_cold: Vec<PathCold>,
    pub all_path_targets: Vec<PathTarget>,
    pub dead_path_targets: usize,
    pub time_wheel: TimeWheel,
    pub seed: u32,
    pub tick: u64,
    pub break_points: Vec<u32>,
    pub break_point: bool,
    pub break_point_node: u32,
    pub back_links: Vec<Vec<u32>>,
    pub detected_links: Vec<Option<u32>>,
    pub in_changed_list: Vec<u64>,
    pub has_external_marks: bool,
    pub changed_needs_prune: bool,
    pub has_blockers: bool,
    pub has_cycles: bool,
    pub has_complex_cycles: bool,
    pub complex_cycles_dirty: bool,
    pub render_signals: Vec<u8>,
    pub deferred_clears: Vec<(u32, u32)>,
    pub deferred_head_ops: Vec<(u32, u32, u8)>,
    pub total_clear_heads: usize,
    pub cycle_chunks: Vec<u32>,
    pub debug_active_nodes_enabled: bool,
    pub debug_active_nodes_stats: DebugActiveNodesStats,
    pub debug_active_nodes: Vec<u32>,
    pub debug_active_flags: Vec<u8>,
    pub last_wheel_events: u32,
}

static mut STATE: Option<GraphState> = None;

pub fn get_state() -> &'static mut GraphState {
    unsafe {
        if STATE.is_none() {
            STATE = Some(GraphState::new());
        }
        STATE.as_mut().unwrap()
    }
}

#[inline(always)]
fn push_changed_unchecked(v: &mut Vec<u32>, idx: u32) {
    unsafe {
        let len = v.len();
        v.as_mut_ptr().add(len).write(idx);
        v.set_len(len + 1);
    }
}

impl GraphState {
    pub fn new() -> Self {
        GraphState {
            nodes: Vec::with_capacity(4096),
            node_links: Vec::with_capacity(4096),
            node_paths: Vec::with_capacity(4096),
            node_paths_count: Vec::with_capacity(4096),
            cold_nodes: Vec::with_capacity(4096),
            chunks: Vec::with_capacity(16),
            changed_nodes: Vec::with_capacity(4096),
            temp_changed_nodes: Vec::with_capacity(4096),
            cycles: Vec::with_capacity(64),
            has_paths: false,
            paths: Vec::with_capacity(64),
            paths_cold: Vec::with_capacity(64),
            all_path_targets: Vec::with_capacity(4096),
            dead_path_targets: 0,
            time_wheel: TimeWheel::new(),
            seed: 0,
            tick: 0,
            break_points: Vec::with_capacity(64),
            break_point: false,
            break_point_node: 0,
            back_links: vec![Vec::new(); 4096],
            detected_links: vec![None; 4096],
            in_changed_list: vec![0; 64],
            has_external_marks: false,
            changed_needs_prune: false,
            has_blockers: false,
            has_cycles: false,
            has_complex_cycles: false,
            complex_cycles_dirty: false,
            render_signals: vec![0; 4096],
            deferred_clears: Vec::with_capacity(4096),
            deferred_head_ops: Vec::new(),
            total_clear_heads: 0,
            cycle_chunks: Vec::with_capacity(64),
            debug_active_nodes_enabled: false,
            debug_active_nodes_stats: DebugActiveNodesStats::default(),
            debug_active_nodes: Vec::with_capacity(1024),
            debug_active_flags: Vec::with_capacity(1024),
            last_wheel_events: 0,
        }
    }

    pub fn clear(&mut self) {
        self.nodes.clear();
        self.node_links.clear();
        self.node_paths.clear();
        self.node_paths_count.clear();
        self.cold_nodes.clear();
        self.chunks.clear();
        self.changed_nodes.clear();
        self.temp_changed_nodes.clear();
        self.cycles.clear();
        self.cycle_chunks.clear();
        self.has_paths = false;
        self.paths.clear();
        self.paths_cold.clear();
        self.all_path_targets.clear();
        self.dead_path_targets = 0;
        self.time_wheel.clear();
        self.tick = 0;
        self.break_points.clear();
        self.break_point = false;
        self.back_links.clear();
        self.back_links.resize(4096, Vec::new());
        self.detected_links.clear();
        self.detected_links.resize(4096, None);
        self.in_changed_list.clear();
        self.in_changed_list.resize(64, 0);
        self.has_external_marks = false;
        self.changed_needs_prune = false;
        self.has_blockers = false;
        self.has_cycles = false;
        self.has_complex_cycles = false;
        self.complex_cycles_dirty = false;
        self.render_signals.clear();
        self.render_signals.resize(4096, 0);
        self.deferred_clears.clear();
        self.deferred_head_ops.clear();
        self.total_clear_heads = 0;
        self.debug_active_nodes_stats = DebugActiveNodesStats::default();
        self.debug_active_nodes.clear();
        self.debug_active_flags.clear();
        self.last_wheel_events = 0;
    }

    pub fn reset_active_nodes_debug_data(&mut self) {
        self.debug_active_nodes_stats = DebugActiveNodesStats::default();
    }

    pub fn store_active_nodes_data(&mut self) {
        let active_count = self.changed_nodes.len();
        self.debug_active_nodes.clear();
        self.debug_active_flags.clear();
        self.debug_active_nodes.reserve(active_count);
        self.debug_active_flags.reserve(active_count);

        let mut changed_count = 0u32;
        let mut skipped_count = 0u32;
        let mut read_heads_count = 0u32;
        let mut write_heads_count = 0u32;
        let mut clear_heads_count = 0u32;
        let mut xor_write_heads_count = 0u32;

        let nodes_ptr = self.nodes.as_ptr();
        let cold_nodes_ptr = self.cold_nodes.as_ptr();

        for i in 0..active_count {
            let node_idx = self.changed_nodes[i];
            let node = unsafe { &*nodes_ptr.add(node_idx as usize) };
            let cold = unsafe { &*cold_nodes_ptr.add(node_idx as usize) };

            let signal = node.signal;
            let last_signal = node.last_signal;
            let flags = node.flags;
            let is_active = signal == NODE_SIGNAL_ACTIVE;
            let is_pending = signal == NODE_SIGNAL_PENDING;
            let is_changed = last_signal != signal;

            let mut node_debug_flags: u8 = 0;
            if is_changed {
                node_debug_flags |= 1 << 0;
                changed_count += 1;
            }
            if is_active {
                node_debug_flags |= 1 << 2;
            } else if is_pending {
                node_debug_flags |= 1 << 3;
            }

            let mut is_active_head = false;
            if (flags & FLAG_IS_CYCLE_HEAD) != 0 {
                match cold.head_type & CYCLE_HEAD_TYPE_MASK {
                    CYCLE_HEAD_TYPE_WRITE => {
                        if is_active {
                            node_debug_flags |= 1 << 5;
                            write_heads_count += 1;
                            is_active_head = true;
                        }
                    }
                    CYCLE_HEAD_TYPE_XOR_WRITE => {
                        if is_active {
                            node_debug_flags |= 1 << 7;
                            xor_write_heads_count += 1;
                            is_active_head = true;
                        }
                    }
                    CYCLE_HEAD_TYPE_CLEAR => {
                        if is_active || node.blocked_count > 0 {
                            node_debug_flags |= 1 << 6;
                            clear_heads_count += 1;
                            is_active_head = true;
                        }
                    }
                    _ => {}
                }
            }

            if (flags & FLAG_IS_READ_HEAD) != 0 || cold.head_type == CYCLE_HEAD_TYPE_READ {
                node_debug_flags |= 1 << 4;
                read_heads_count += 1;
            }

            if !is_changed && !is_active_head {
                node_debug_flags |= 1 << 1;
                skipped_count += 1;
            }

            self.debug_active_nodes.push(node_idx);
            self.debug_active_flags.push(node_debug_flags);
        }

        let time_wheel_events = self.last_wheel_events;
        let time_wheel_scheduled = if self.has_paths {
            self.time_wheel.total_scheduled()
        } else {
            0
        };

        let stats = &mut self.debug_active_nodes_stats;
        stats.ticks_count += 1.0;
        stats.total_active_nodes += active_count as f64;
        stats.last_tick_active_nodes = active_count as f64;
        stats.max_active_nodes = stats.max_active_nodes.max(active_count as f64);

        stats.total_changed_nodes += changed_count as f64;
        stats.last_tick_changed_nodes = changed_count as f64;
        stats.max_changed_nodes = stats.max_changed_nodes.max(changed_count as f64);

        stats.total_skipped_nodes += skipped_count as f64;
        stats.last_tick_skipped_nodes = skipped_count as f64;

        stats.total_read_heads += read_heads_count as f64;
        stats.last_tick_read_heads = read_heads_count as f64;

        stats.total_write_heads += write_heads_count as f64;
        stats.last_tick_write_heads = write_heads_count as f64;

        stats.total_clear_heads += clear_heads_count as f64;
        stats.last_tick_clear_heads = clear_heads_count as f64;

        stats.total_xor_write_heads += xor_write_heads_count as f64;
        stats.last_tick_xor_write_heads = xor_write_heads_count as f64;

        stats.time_wheel_events_scheduled = time_wheel_scheduled as f64;
        stats.total_time_wheel_events += time_wheel_events as f64;
        stats.last_tick_time_wheel_events = time_wheel_events as f64;
        stats.max_time_wheel_events = stats.max_time_wheel_events.max(time_wheel_events as f64);
    }

    pub fn ensure_node_capacity(&mut self, count: usize) {
        if self.nodes.len() < count {
            self.nodes.resize_with(count, || Node {
                node_type: 0,
                flags: 0,
                signal: 0,
                last_signal: 0,
                signals_count: 0,
                blocked_count: 0,
                links_count: 0,
                detectors_count: 0,
            });
            self.node_links.resize(count, [0u32; 4]);
            self.node_paths.resize(count, [0u32; 8]);
            self.node_paths_count.resize(count, 0);
            self.cold_nodes.resize(count, DEFAULT_NODE_COLD);
            if self.render_signals.len() < count {
                self.render_signals.resize(count, 0);
            }
            if self.back_links.len() < count {
                self.back_links.resize(count, Vec::new());
            }
            if self.detected_links.len() < count {
                self.detected_links.resize(count, None);
            }
            let words = (count + 63) / 64;
            if self.in_changed_list.len() < words {
                self.in_changed_list.resize(words, 0);
            }
        }
        if self.temp_changed_nodes.capacity() < count {
            self.temp_changed_nodes.reserve(count);
        }
        if self.changed_nodes.capacity() < count {
            self.changed_nodes.reserve(count);
        }
        if self.deferred_clears.capacity() < count {
            self.deferred_clears
                .reserve(count - self.deferred_clears.capacity());
        }
    }

    pub fn ensure_chunk_capacity(&mut self, count: usize) {
        if self.chunks.len() < count {
            self.chunks.resize_with(count, Chunk::new);
        }
    }

    pub fn register_chunk(&mut self, chunk_idx: u32, x: i32, y: i32) {
        self.ensure_chunk_capacity((chunk_idx + 1) as usize);
        let chunk = &mut self.chunks[chunk_idx as usize];
        chunk.x = x;
        chunk.y = y;
        chunk.flags |= CHUNK_FLAG_IS_DIRTY;
    }

    #[inline(always)]
    pub fn make_dirty_chunk(&mut self, chunk_idx: u32) {
        unsafe {
            let chunk = self.chunks.get_unchecked_mut(chunk_idx as usize);
            if chunk.flags & CHUNK_FLAG_IS_DIRTY == 0 {
                chunk.flags |= CHUNK_FLAG_IS_DIRTY;
            }
        }
    }

    #[inline(always)]
    pub fn mark_cycles_dirty_bulk(&mut self) {
        for i in 0..self.cycle_chunks.len() {
            let chunk_idx = self.cycle_chunks[i];
            self.make_dirty_chunk(chunk_idx);
        }
    }

    pub fn rebuild_cycle_chunks(&mut self) {
        let mut chunks = Vec::new();
        for cycle in &self.cycles {
            if let Some(ref c) = cycle {
                for &chunk_idx in &c.chunks {
                    if !chunks.contains(&chunk_idx) {
                        chunks.push(chunk_idx);
                    }
                }
            }
        }
        self.cycle_chunks = chunks;
    }

    #[inline(always)]
    pub fn make_undirty_chunk(&mut self, chunk_idx: u32) {
        unsafe {
            self.chunks.get_unchecked_mut(chunk_idx as usize).flags &= !CHUNK_FLAG_IS_DIRTY;
        }
    }

    pub fn get_node_signal(&self, node_idx: u32) -> u8 {
        if node_idx as usize >= self.nodes.len() {
            return NODE_SIGNAL_NONE;
        }
        let node = &self.nodes[node_idx as usize];
        let cold = &self.cold_nodes[node_idx as usize];
        if cold.is_in_cycle && cold.head_type == CYCLE_HEAD_TYPE_NONE {
            let cycle_idx = cold.cycle_idx;
            let cycle_offset = cold.cycle_offset;
            if let Some(ref cycle_state) = self.cycles[cycle_idx as usize] {
                let is_active = cycle_state.get_bit(self.tick, cycle_offset);
                if is_active {
                    return NODE_SIGNAL_ACTIVE;
                }
                return NODE_SIGNAL_NONE;
            }
            return NODE_SIGNAL_NONE;
        }
        if cold.is_in_path {
            let path_idx = cold.path_idx as usize;
            let path_dist = cold.path_distance;
            let path_local_idx = cold.path_local_idx;
            if path_idx < self.paths.len() {
                let path_hot = unsafe {
                    let ptr = self.paths.as_ptr().add(path_idx) as *mut PathHot;
                    &mut *ptr
                };
                if path_hot.is_valid() {
                    let path_cold = unsafe {
                        let ptr = self.paths_cold.as_ptr().add(path_idx) as *mut PathCold;
                        &mut *ptr
                    };
                    let is_active =
                        path_hot.node_signal_at(path_cold, self.tick, path_dist, path_local_idx);
                    if is_active {
                        return NODE_SIGNAL_ACTIVE;
                    }
                    return NODE_SIGNAL_NONE;
                }
            }
            return NODE_SIGNAL_NONE;
        }
        node.signal
    }

    pub fn add_cycle(&mut self, cycle_idx: u32, length: u32) {
        self.has_cycles = true;
        let idx = cycle_idx as usize;
        if idx >= self.cycles.len() {
            self.cycles.resize_with(idx + 1, || None);
        }
        self.cycles[idx] = Some(CycleState::new(cycle_idx, length));
    }

    pub fn remove_cycle(&mut self, cycle_idx: u32) {
        let idx = cycle_idx as usize;
        if idx < self.cycles.len() {
            self.cycles[idx] = None;
            self.has_cycles = self.cycles.iter().any(|c| c.is_some());
        }
    }

    #[inline(always)]
    pub fn mark_node_as_changed_non_temp(&mut self, node_idx: u32) {
        if !self.has_external_marks {
            for &idx in &self.changed_nodes {
                let word = (idx >> 6) as usize;
                if word < self.in_changed_list.len() {
                    self.in_changed_list[word] |= 1u64 << (idx & 63);
                }
            }
            self.has_external_marks = true;
        }
        let word = (node_idx >> 6) as usize;
        if word >= self.in_changed_list.len() {
            self.in_changed_list.resize(word + 1, 0);
        }
        let bit = 1u64 << (node_idx & 63);
        if self.in_changed_list[word] & bit != 0 {
            return;
        }
        self.in_changed_list[word] |= bit;
        self.changed_nodes.push(node_idx);
    }

    pub fn update_node_back_links(&mut self, node_idx: u32, new_links: &[u32]) {
        let (old_links, old_count) = if (node_idx as usize) < self.nodes.len() {
            let node = &self.nodes[node_idx as usize];
            (
                self.node_links[node_idx as usize],
                node.links_count as usize,
            )
        } else {
            ([0u32; 4], 0)
        };

        for i in 0..old_count {
            let target_idx = old_links[i] as usize;
            if target_idx < self.nodes.len() && target_idx < self.back_links.len() {
                self.back_links[target_idx].retain(|&x| x != node_idx);
            }
        }

        for &target_idx in new_links {
            self.ensure_node_capacity((target_idx + 1) as usize);

            if (target_idx as usize) >= self.back_links.len() {
                self.back_links
                    .resize_with((target_idx + 1) as usize, Vec::new);
            }

            let back_links = &mut self.back_links[target_idx as usize];
            if !back_links.contains(&node_idx) {
                back_links.push(node_idx);
            }
        }
    }

    #[cold]
    #[inline(never)]
    fn clear_external_marks(&mut self) {
        for &idx in &self.changed_nodes {
            self.in_changed_list[(idx >> 6) as usize] &= !(1u64 << (idx & 63));
        }
        self.has_external_marks = false;
    }

    #[cold]
    #[inline(never)]
    fn prune_path_nodes_from_changed(&mut self) {
        let cold = &self.cold_nodes;
        self.changed_nodes
            .retain(|&x| (x as usize) >= cold.len() || !cold[x as usize].is_in_path);
        self.temp_changed_nodes
            .retain(|&x| (x as usize) >= cold.len() || !cold[x as usize].is_in_path);
        self.changed_needs_prune = false;
    }

    #[inline(always)]
    pub fn update_state(&mut self) {
        self.run_ticks_fast(1);
    }

    pub fn recompute_has_complex_cycles(&mut self) {
        let mut complex = false;
        for i in 0..self.nodes.len() {
            if (self.nodes[i].flags & FLAG_IS_CYCLE_HEAD) != 0
                && ((self.cold_nodes[i].head_type & CYCLE_HEAD_FLAG_DEFER) != 0
                    || self.nodes[i].links_count > 0)
            {
                complex = true;
                break;
            }
        }
        self.has_complex_cycles = complex;
        self.complex_cycles_dirty = false;
    }

    pub fn run_ticks_fast(&mut self, count: u32) {
        if count == 0 {
            return;
        }
        if self.changed_needs_prune {
            self.prune_path_nodes_from_changed();
        }
        if self.complex_cycles_dirty {
            self.recompute_has_complex_cycles();
        }
        if self.has_cycles && self.has_complex_cycles {
            self.run_ticks_fast_complex(count);
            return;
        }
        match (self.has_blockers, self.has_cycles, self.has_paths) {
            (false, false, false) => self.run_ticks_fast_impl::<false, false, false, false>(count),
            (true, false, false) => self.run_ticks_fast_impl::<true, false, false, false>(count),
            (false, true, false) => self.run_ticks_fast_impl::<false, true, false, false>(count),
            (true, true, false) => self.run_ticks_fast_impl::<true, true, false, false>(count),
            (false, false, true) => self.run_ticks_fast_impl::<false, false, true, false>(count),
            (true, false, true) => self.run_ticks_fast_impl::<true, false, true, false>(count),
            (false, true, true) => self.run_ticks_fast_impl::<false, true, true, false>(count),
            (true, true, true) => self.run_ticks_fast_impl::<true, true, true, false>(count),
        }
    }

    #[cold]
    #[inline(never)]
    fn run_ticks_fast_complex(&mut self, count: u32) {
        match (self.has_blockers, self.has_paths) {
            (false, false) => self.run_ticks_fast_impl::<false, true, false, true>(count),
            (true, false) => self.run_ticks_fast_impl::<true, true, false, true>(count),
            (false, true) => self.run_ticks_fast_impl::<false, true, true, true>(count),
            (true, true) => self.run_ticks_fast_impl::<true, true, true, true>(count),
        }
    }

    #[inline(always)]
    fn run_ticks_fast_impl<
        const HAS_BLOCKERS: bool,
        const HAS_CYCLES: bool,
        const HAS_PATHS: bool,
        const HAS_COMPLEX_CYCLES: bool,
    >(
        &mut self,
        count: u32,
    ) {
        if self.has_external_marks {
            self.clear_external_marks();
        }

        let nodes_ptr = self.nodes.as_mut_ptr();
        let node_links_ptr = self.node_links.as_ptr();
        let node_paths_ptr = self.node_paths.as_ptr();
        let node_paths_count_ptr = self.node_paths_count.as_ptr();
        let cold_nodes_ptr = self.cold_nodes.as_mut_ptr();
        let all_path_targets_ptr = self.all_path_targets.as_ptr();
        let paths_ptr = self.paths.as_mut_ptr();
        let short_buckets_ptr = self.time_wheel.short_buckets.as_mut_ptr();
        let mut curr_ptr = self.changed_nodes.as_mut_ptr();
        let mut next_ptr = self.temp_changed_nodes.as_mut_ptr();
        let deferred_clears_base = self.deferred_clears.as_mut_ptr();
        let mut len = self.changed_nodes.len();
        let mut tick = self.tick;
        let pulse_record_start_tick = tick
            .saturating_add(count as u64)
            .saturating_sub(WHEEL_SIZE as u64);
        let mut swapped = false;

        for _ in 0..count {
            let mut write_ptr = next_ptr;
            #[allow(unused_mut, unused_variables)]
            let mut has_deferred_ops = false;

            if HAS_PATHS {
                let short_slot = (tick as usize) & SHORT_WHEEL_MASK;
                let s_bucket = unsafe { &mut *short_buckets_ptr.add(short_slot) };
                let s_len = s_bucket.len as usize;
                let mut wheel_events = s_len as u32;
                if s_len != 0 {
                    let inline_len = s_len.min(INLINE_BUCKET_CAP);
                    for i in 0..inline_len {
                        let entry = unsafe { *s_bucket.inline.get_unchecked(i) };
                        let target_idx = (entry >> 8) as usize;
                        let delta = entry as u8;
                        let target = unsafe { &mut *nodes_ptr.add(target_idx) };
                        target.signals_count = target.signals_count.wrapping_add(delta);
                        let is_new = ((target.flags & FLAG_IS_CHANGED) == 0) as usize;
                        target.flags |= FLAG_IS_CHANGED;
                        unsafe {
                            *write_ptr = target_idx as u32;
                            write_ptr = write_ptr.add(is_new);
                        }
                    }
                    if s_len > INLINE_BUCKET_CAP {
                        write_ptr = Self::drain_bucket_spill(s_bucket, nodes_ptr, write_ptr);
                    }
                    s_bucket.len = 0;
                }

                if self.time_wheel.long_active_count != 0 {
                    let (new_wp, extra) = Self::drain_long_wheel_slot(
                        &mut self.time_wheel,
                        tick,
                        nodes_ptr,
                        write_ptr,
                    );
                    write_ptr = new_wp;
                    wheel_events += extra;
                }
                self.last_wheel_events = wheel_events;
            }

            let end_curr = unsafe { curr_ptr.add(len) };
            let mut read_curr = curr_ptr;
            let mut clear_ptr = deferred_clears_base;

            while read_curr < end_curr {
                let node_idx = unsafe { *read_curr };
                read_curr = unsafe { read_curr.add(1) };

                let node = unsafe { &mut *nodes_ptr.add(node_idx as usize) };

                let signal = node.signal;
                let flags = node.flags;

                let is_cycle_head = HAS_CYCLES && (flags & FLAG_IS_CYCLE_HEAD) != 0;

                if is_cycle_head {
                    let cold = unsafe { &*cold_nodes_ptr.add(node_idx as usize) };
                    let raw_head_type = cold.head_type;
                    let blocked_count = node.blocked_count;
                    let is_active = signal == NODE_SIGNAL_ACTIVE;

                    if !HAS_COMPLEX_CYCLES {
                        if !is_active
                            && (blocked_count == 0 || raw_head_type != CYCLE_HEAD_TYPE_CLEAR)
                        {
                            continue;
                        }

                        let cycle_idx = cold.cycle_idx;
                        let cycle_offset = cold.cycle_offset;

                        let cycle_state = unsafe {
                            self.cycles
                                .get_unchecked_mut(cycle_idx as usize)
                                .as_mut()
                                .unwrap_unchecked()
                        };
                        match raw_head_type {
                            CYCLE_HEAD_TYPE_WRITE => {
                                cycle_state.write_bit(tick, cycle_offset);
                            }
                            CYCLE_HEAD_TYPE_XOR_WRITE => {
                                cycle_state.xor_bit(tick, cycle_offset);
                            }
                            CYCLE_HEAD_TYPE_CLEAR => unsafe {
                                *clear_ptr = (cycle_idx, cycle_offset);
                                clear_ptr = clear_ptr.add(1);
                            },
                            _ => {}
                        }

                        if node.flags & FLAG_IS_CHANGED == 0 {
                            node.flags |= FLAG_IS_CHANGED;
                            unsafe {
                                *write_ptr = node_idx;
                                write_ptr = write_ptr.add(1);
                            }
                        }
                        continue;
                    } else {
                        let cycle_head_type = raw_head_type & CYCLE_HEAD_TYPE_MASK;
                        let should_write = is_active
                            || (blocked_count != 0 && cycle_head_type == CYCLE_HEAD_TYPE_CLEAR);

                        if should_write {
                            let cycle_idx = cold.cycle_idx;
                            let cycle_offset = cold.cycle_offset;

                            if (raw_head_type & CYCLE_HEAD_FLAG_DEFER) == 0 {
                                let cycle_state = unsafe {
                                    self.cycles
                                        .get_unchecked_mut(cycle_idx as usize)
                                        .as_mut()
                                        .unwrap_unchecked()
                                };
                                match cycle_head_type {
                                    CYCLE_HEAD_TYPE_WRITE => {
                                        cycle_state.write_bit(tick, cycle_offset);
                                    }
                                    CYCLE_HEAD_TYPE_XOR_WRITE => {
                                        cycle_state.xor_bit(tick, cycle_offset);
                                    }
                                    CYCLE_HEAD_TYPE_CLEAR => unsafe {
                                        *clear_ptr = (cycle_idx, cycle_offset);
                                        clear_ptr = clear_ptr.add(1);
                                    },
                                    _ => {}
                                }
                            } else {
                                has_deferred_ops = true;
                                Self::push_deferred_head_op(
                                    &mut self.deferred_head_ops,
                                    cycle_idx,
                                    cycle_offset,
                                    cycle_head_type,
                                );
                            }

                            if node.flags & FLAG_IS_CHANGED == 0 {
                                node.flags |= FLAG_IS_CHANGED;
                                unsafe {
                                    *write_ptr = node_idx;
                                    write_ptr = write_ptr.add(1);
                                }
                            }
                        }

                        if node.links_count == 0 {
                            continue;
                        }
                    }
                }

                let last_signal = node.last_signal;
                let is_changed = last_signal != signal;

                if is_changed {
                    let node_type = node.type_id();
                    let is_active = signal == NODE_SIGNAL_ACTIVE;
                    let is_delayed = ((signal | last_signal) & 2 != 0)
                        && (((node_type == NODE_TYPE_DELAY) & (signal == NODE_SIGNAL_PENDING))
                            | ((!is_active) & (last_signal == NODE_SIGNAL_PENDING)));

                    if !is_delayed {
                        let links_count = node.links_count as usize;

                        if links_count != 0 {
                            let delta = ((is_active as u8) << 1).wrapping_sub(1);
                            let links = unsafe { &*node_links_ptr.add(node_idx as usize) };
                            let is_blocker = HAS_BLOCKERS && node_type == NODE_TYPE_BLOCKER;
                            if is_blocker {
                                let cold = unsafe { &*cold_nodes_ptr.add(node_idx as usize) };
                                let blocked_link_idx = cold.blocked_link;
                                for k in 0..links_count {
                                    let edge_idx = links[k] as usize;
                                    let edge = unsafe { &mut *nodes_ptr.add(edge_idx) };
                                    let mut flags = edge.flags;
                                    if edge_idx as u32 == blocked_link_idx {
                                        let new_blocked = edge.blocked_count.wrapping_add(delta);
                                        edge.blocked_count = new_blocked;
                                        if new_blocked > 0 {
                                            flags |= FLAG_IS_BLOCKED;
                                        } else {
                                            flags &= !FLAG_IS_BLOCKED;
                                        }
                                    } else {
                                        edge.signals_count = edge.signals_count.wrapping_add(delta);
                                    }
                                    let is_new = ((flags & FLAG_IS_CHANGED) == 0) as usize;
                                    edge.flags = flags | FLAG_IS_CHANGED;
                                    unsafe {
                                        *write_ptr = edge_idx as u32;
                                        write_ptr = write_ptr.add(is_new);
                                    }
                                }
                            } else {
                                for k in 0..links_count {
                                    let edge_idx = links[k] as usize;
                                    let edge = unsafe { &mut *nodes_ptr.add(edge_idx) };
                                    let is_new = ((edge.flags & FLAG_IS_CHANGED) == 0) as usize;
                                    edge.flags |= FLAG_IS_CHANGED;
                                    unsafe {
                                        *write_ptr = edge_idx as u32;
                                        write_ptr = write_ptr.add(is_new);
                                    }
                                    edge.signals_count = edge.signals_count.wrapping_add(delta);
                                }
                            }
                        }
                    }

                    if HAS_PATHS && (flags & FLAG_IS_PATH_SOURCE) != 0 {
                        let count =
                            unsafe { *node_paths_count_ptr.add(node_idx as usize) } as usize;
                        let paths = unsafe { &*node_paths_ptr.add(node_idx as usize) };
                        for k in 0..count {
                            let path_idx = paths[k];
                            let path = unsafe { &mut *paths_ptr.add(path_idx as usize) };
                            let pflags = path.flags;
                            let is_on = if (pflags & PATH_FLAG_DETECTOR) != 0 {
                                signal != NODE_SIGNAL_NONE
                            } else {
                                is_active
                            };
                            if ((pflags & PATH_FLAG_ACTIVE) != 0) == is_on {
                                continue;
                            }
                            if tick >= pulse_record_start_tick {
                                let path_cold =
                                    unsafe { self.paths_cold.get_unchecked_mut(path_idx as usize) };
                                path.record_edge(path_cold, tick, is_on);
                            } else {
                                path.set_input_active(is_on);
                                path.last_on_tick = if is_on { tick } else { u64::MAX };
                            }
                            let delta = if is_on { 1u32 } else { 0xFFu32 };
                            if (pflags & PATH_FLAG_SINGLE) != 0 {
                                let value = (path.target_or_start << 8) | delta;
                                let delay = path.delay_or_count as usize;
                                if delay < SHORT_WHEEL_SIZE {
                                    let slot =
                                        ((tick as usize).wrapping_add(delay)) & SHORT_WHEEL_MASK;
                                    let b = unsafe { &mut *short_buckets_ptr.add(slot) };
                                    let blen = b.len as usize;
                                    if blen < INLINE_BUCKET_CAP {
                                        unsafe {
                                            *b.inline.get_unchecked_mut(blen) = value;
                                        }
                                    } else {
                                        b.spill.push(value);
                                    }
                                    b.len = (blen + 1) as u32;
                                } else {
                                    let slot = ((tick as usize).wrapping_add(delay)) & WHEEL_MASK;
                                    self.time_wheel.schedule_raw(slot, value);
                                }
                            } else {
                                let tc = path.delay_or_count as usize;
                                if tc != 0 {
                                    let start = path.target_or_start as usize;
                                    let end = start + tc;
                                    for i in start..end {
                                        let pt = unsafe { *all_path_targets_ptr.add(i) };
                                        let value = (pt.target_node << 8) | delta;
                                        self.time_wheel.schedule_raw_owned_with_delay(
                                            tick,
                                            pt.delay as usize,
                                            value,
                                            path_idx,
                                        );
                                    }
                                }
                            }
                        }
                    }

                    let detectors_count = node.detectors_count as usize;

                    if detectors_count != 0 {
                        let cold = unsafe { &*cold_nodes_ptr.add(node_idx as usize) };
                        let detectors = &cold.detectors;
                        let sig_count = (signal != NODE_SIGNAL_NONE) as u8;

                        if detectors_count == 1 {
                            let detector_idx = unsafe { *detectors.get_unchecked(0) } as usize;
                            let detector = unsafe { &mut *nodes_ptr.add(detector_idx) };
                            detector.signals_count = sig_count;
                            let is_new = ((detector.flags & FLAG_IS_CHANGED) == 0) as usize;
                            detector.flags |= FLAG_IS_CHANGED;
                            unsafe {
                                *write_ptr = detector_idx as u32;
                                write_ptr = write_ptr.add(is_new);
                            }
                        } else {
                            for k in 0..detectors_count {
                                let detector_idx = detectors[k] as usize;
                                let detector = unsafe { &mut *nodes_ptr.add(detector_idx) };
                                detector.signals_count = sig_count;
                                let is_new = ((detector.flags & FLAG_IS_CHANGED) == 0) as usize;
                                detector.flags |= FLAG_IS_CHANGED;
                                unsafe {
                                    *write_ptr = detector_idx as u32;
                                    write_ptr = write_ptr.add(is_new);
                                }
                            }
                        }
                    }

                    node.last_signal = signal;
                }

                if (flags & REQUEUE_MASK) != 0 {
                    let should_requeue = if (flags & FLAG_IS_UPDATED) != 0 {
                        node.flags &= !FLAG_IS_UPDATED;
                        true
                    } else if is_changed && (flags & FLAG_IS_ADDITIONAL_UPDATE) != 0 {
                        true
                    } else if HAS_CYCLES && (flags & FLAG_IS_READ_HEAD) != 0 {
                        node.signals_count > 0
                    } else if (flags & FLAG_IS_REQUEUE_TYPE) != 0 {
                        if node.type_id() == NODE_TYPE_RANDOM {
                            node.signals_count > 0
                        } else {
                            signal != NODE_SIGNAL_NONE && node.signals_count == 0
                        }
                    } else {
                        false
                    };

                    if should_requeue {
                        let is_new = ((node.flags & FLAG_IS_CHANGED) == 0) as usize;
                        node.flags |= FLAG_IS_CHANGED;
                        unsafe {
                            *write_ptr = node_idx;
                            write_ptr = write_ptr.add(is_new);
                        }
                    }
                }
            }

            if HAS_CYCLES {
                let end_clear = clear_ptr;
                let mut read_clear = deferred_clears_base;
                while read_clear < end_clear {
                    let (c_idx, c_offset) = unsafe { *read_clear };
                    read_clear = unsafe { read_clear.add(1) };
                    let cycle_state = unsafe {
                        self.cycles
                            .get_unchecked_mut(c_idx as usize)
                            .as_mut()
                            .unwrap_unchecked()
                    };
                    cycle_state.clear_bit(tick, c_offset);
                }
            }

            let mut read_next = next_ptr;
            let mut keep_ptr = next_ptr;
            while read_next < write_ptr {
                let node_idx = unsafe { *read_next };
                read_next = unsafe { read_next.add(1) };
                let node = unsafe { &mut *nodes_ptr.add(node_idx as usize) };
                let dword = unsafe { *(node as *const Node as *const u32) };
                let flags = dword as u8;
                let type_and_signal = (dword >> 8) as u16;
                let last_signal = (dword >> 24) as u8;
                let signals_count = node.signals_count;

                let lut_index = ((type_and_signal as usize) << 4) | (signals_count as usize);
                let signal = if (flags
                    & (FLAG_IS_READ_HEAD | FLAG_IS_REQUEUE_TYPE | FLAG_IS_BLOCKED))
                    == 0
                {
                    unsafe { *STATE_LUT.get_unchecked(lut_index) }
                } else if (flags & FLAG_IS_BLOCKED) != 0 {
                    NODE_SIGNAL_NONE
                } else if HAS_CYCLES && (flags & FLAG_IS_READ_HEAD) != 0 {
                    if signals_count > 1 {
                        NODE_SIGNAL_ACTIVE
                    } else if signals_count == 0 {
                        NODE_SIGNAL_NONE
                    } else {
                        let cold = unsafe { &*cold_nodes_ptr.add(node_idx as usize) };
                        let cycle_state = unsafe {
                            self.cycles
                                .get_unchecked_mut(cold.cycle_idx as usize)
                                .as_mut()
                                .unwrap_unchecked()
                        };
                        cycle_state.get_bit_fast(tick, cold.cycle_offset) as u8
                    }
                } else if (dword >> 8) as u8 == NODE_TYPE_RANDOM {
                    if signals_count > 0
                        && random_bool(
                            self.seed,
                            unsafe { (*cold_nodes_ptr.add(node_idx as usize)).pos_hash },
                            tick as u32,
                        )
                    {
                        NODE_SIGNAL_ACTIVE
                    } else {
                        NODE_SIGNAL_NONE
                    }
                } else {
                    unsafe { *STATE_LUT.get_unchecked(lut_index) }
                };

                node.signal = signal;
                node.flags = flags & !FLAG_IS_CHANGED;

                let needs_phase1 =
                    (signal != last_signal) | ((flags & (REQUEUE_MASK | FLAG_IS_CYCLE_HEAD)) != 0);
                unsafe {
                    *keep_ptr = node_idx;
                    keep_ptr = keep_ptr.add(needs_phase1 as usize);
                }
            }

            if HAS_COMPLEX_CYCLES && has_deferred_ops {
                Self::apply_deferred_head_ops(
                    self.cycles.as_mut_ptr(),
                    &mut self.deferred_head_ops,
                    tick,
                );
            }

            len = unsafe { keep_ptr.offset_from(next_ptr) as usize };
            std::mem::swap(&mut curr_ptr, &mut next_ptr);
            swapped = !swapped;
            tick += 1;
        }

        self.tick = tick;
        if swapped {
            std::mem::swap(&mut self.changed_nodes, &mut self.temp_changed_nodes);
        }
        unsafe {
            self.changed_nodes.set_len(len);
            self.temp_changed_nodes.set_len(0);
        }
    }

    #[cold]
    #[inline(never)]
    fn drain_bucket_spill(
        bucket: &mut WheelBucket,
        nodes_ptr: *mut Node,
        mut write_ptr: *mut u32,
    ) -> *mut u32 {
        for &entry in bucket.spill.iter() {
            let target_idx = (entry >> 8) as usize;
            let delta = entry as u8;
            let target = unsafe { &mut *nodes_ptr.add(target_idx) };
            target.signals_count = target.signals_count.wrapping_add(delta);
            let is_new = ((target.flags & FLAG_IS_CHANGED) == 0) as usize;
            target.flags |= FLAG_IS_CHANGED;
            unsafe {
                *write_ptr = target_idx as u32;
                write_ptr = write_ptr.add(is_new);
            }
        }
        bucket.spill.clear();
        write_ptr
    }

    #[cold]
    #[inline(never)]
    fn drain_long_wheel_slot(
        tw: &mut TimeWheel,
        tick: u64,
        nodes_ptr: *mut Node,
        mut write_ptr: *mut u32,
    ) -> (*mut u32, u32) {
        let slot = (tick as usize) & WHEEL_MASK;
        let bucket = unsafe { tw.buckets.get_unchecked_mut(slot) };
        let bucket_len = bucket.len as usize;
        if bucket_len == 0 {
            return (write_ptr, 0);
        }
        tw.long_active_count -= bucket_len as u32;
        let inline_len = bucket_len.min(INLINE_BUCKET_CAP);
        for i in 0..inline_len {
            let entry = unsafe { *bucket.inline.get_unchecked(i) };
            let target_idx = (entry >> 8) as usize;
            let delta = entry as u8;
            let target = unsafe { &mut *nodes_ptr.add(target_idx) };
            target.signals_count = target.signals_count.wrapping_add(delta);
            let is_new = ((target.flags & FLAG_IS_CHANGED) == 0) as usize;
            target.flags |= FLAG_IS_CHANGED;
            unsafe {
                *write_ptr = target_idx as u32;
                write_ptr = write_ptr.add(is_new);
            }
        }
        if bucket_len > INLINE_BUCKET_CAP {
            write_ptr = Self::drain_bucket_spill(bucket, nodes_ptr, write_ptr);
        }
        bucket.len = 0;
        (write_ptr, bucket_len as u32)
    }

    #[cold]
    #[inline(never)]
    fn push_deferred_head_op(
        ops: &mut Vec<(u32, u32, u8)>,
        cycle_idx: u32,
        cycle_offset: u32,
        head_type: u8,
    ) {
        ops.push((cycle_idx, cycle_offset, head_type));
    }

    #[cold]
    #[inline(never)]
    fn apply_deferred_head_ops(
        cycles_ptr: *mut Option<CycleState>,
        ops: &mut Vec<(u32, u32, u8)>,
        tick: u64,
    ) {
        // Apply WRITE / XOR_WRITE first, then CLEAR so CLEAR always wins on the same node.
        for &(c_idx, c_offset, h_type) in ops.iter() {
            if h_type == CYCLE_HEAD_TYPE_WRITE {
                let cycle_state = unsafe {
                    (*cycles_ptr.add(c_idx as usize))
                        .as_mut()
                        .unwrap_unchecked()
                };
                cycle_state.write_bit(tick, c_offset);
            } else if h_type == CYCLE_HEAD_TYPE_XOR_WRITE {
                let cycle_state = unsafe {
                    (*cycles_ptr.add(c_idx as usize))
                        .as_mut()
                        .unwrap_unchecked()
                };
                cycle_state.xor_bit(tick, c_offset);
            }
        }
        for &(c_idx, c_offset, h_type) in ops.iter() {
            if h_type == CYCLE_HEAD_TYPE_CLEAR {
                let cycle_state = unsafe {
                    (*cycles_ptr.add(c_idx as usize))
                        .as_mut()
                        .unwrap_unchecked()
                };
                cycle_state.clear_bit(tick, c_offset);
            }
        }
        ops.clear();
    }

    #[cold]
    #[inline(never)]
    pub fn check_breakpoints(&mut self) {
        let nodes_ptr = self.nodes.as_ptr();
        for &node_idx in &self.break_points {
            let node = unsafe { &*nodes_ptr.add(node_idx as usize) };

            if node.signal == NODE_SIGNAL_ACTIVE && node.last_signal == NODE_SIGNAL_NONE {
                self.break_point = true;
                self.break_point_node = node_idx;
                break;
            }
        }
    }

    #[inline(always)]
    fn update_node_signal(&self, node_idx: u32, node_ptr: *const Node, tick: u64) -> u8 {
        let node = unsafe { &*node_ptr };
        let signals_count = node.signals_count;
        let flags = node.flags;

        if (flags & (FLAG_IS_READ_HEAD | FLAG_IS_REQUEUE_TYPE)) != 0 {
            if (flags & FLAG_IS_READ_HEAD) != 0 {
                if signals_count > 1 {
                    return NODE_SIGNAL_ACTIVE;
                }
                if signals_count == 0 {
                    return NODE_SIGNAL_NONE;
                }

                let cold = &self.cold_nodes[node_idx as usize];
                let cycle_idx = cold.cycle_idx;
                let cycle_offset = cold.cycle_offset;

                if let Some(ref cycle_state) = self.cycles[cycle_idx as usize] {
                    let cycle_active = cycle_state.get_bit(tick, cycle_offset);
                    return if cycle_active {
                        NODE_SIGNAL_ACTIVE
                    } else {
                        NODE_SIGNAL_NONE
                    };
                }
                return node.signal;
            }

            if node.node_type == NODE_TYPE_RANDOM {
                return if signals_count > 0
                    && random_bool(
                        self.seed,
                        self.cold_nodes[node_idx as usize].pos_hash,
                        tick as u32,
                    ) {
                    NODE_SIGNAL_ACTIVE
                } else {
                    NODE_SIGNAL_NONE
                };
            }
        }

        let lut_index = ((node.type_and_signal() as usize) << 4) | (signals_count as usize);
        unsafe { *STATE_LUT.get_unchecked(lut_index) }
    }

    pub fn full_node_state_calculate(&mut self, node_idx: u32) {
        if self.cold_nodes[node_idx as usize].is_in_path {
            return;
        }
        let node_type = self.nodes[node_idx as usize].type_id();
        if node_type == NODE_TYPE_EMPTY {
            let n = &mut self.nodes[node_idx as usize];
            n.signal = NODE_SIGNAL_NONE;
            n.last_signal = NODE_SIGNAL_NONE;
            n.signals_count = 0;
            n.blocked_count = 0;
            n.flags &= !(FLAG_IS_BLOCKED | FLAG_IS_CHANGED | FLAG_IS_UPDATED);
            return;
        }
        let is_detector = node_type == NODE_TYPE_DETECTOR;

        let mut signals_count = 0;
        let mut blocked_count = 0;

        if is_detector {
            if let Some(detected_idx) = self.detected_links[node_idx as usize] {
                let det_cold = &self.cold_nodes[detected_idx as usize];
                let is_on = if det_cold.is_in_path {
                    let path_idx = det_cold.path_idx as usize;
                    if path_idx < self.paths.len() {
                        let path = unsafe {
                            let ptr = self.paths.as_ptr().add(path_idx) as *mut PathHot;
                            &mut *ptr
                        };
                        let path_cold = unsafe {
                            let ptr = self.paths_cold.as_ptr().add(path_idx) as *mut PathCold;
                            &mut *ptr
                        };
                        path.is_valid()
                            && path.was_node_active_before(
                                path_cold,
                                self.tick,
                                det_cold.path_distance,
                                det_cold.path_local_idx,
                            )
                    } else {
                        false
                    }
                } else {
                    self.nodes[detected_idx as usize].last_signal != NODE_SIGNAL_NONE
                };
                signals_count = is_on as u8;
            }
        }

        let back_links = &self.back_links[node_idx as usize];

        for &back_idx in back_links {
            let back_node = &self.nodes[back_idx as usize];
            let cold = &self.cold_nodes[back_idx as usize];
            let head_type = cold.head_type;
            let is_bypassed_head = head_type != CYCLE_HEAD_TYPE_NONE
                && head_type != CYCLE_HEAD_TYPE_READ
                && back_node.links_count == 0;

            if is_bypassed_head {
                continue;
            }

            let back_last_signal = if cold.is_in_path {
                let path_idx = cold.path_idx as usize;
                let path_dist = cold.path_distance;
                let path_local_idx = cold.path_local_idx;
                if path_idx < self.paths.len() {
                    let path = unsafe {
                        let ptr = self.paths.as_ptr().add(path_idx) as *mut PathHot;
                        &mut *ptr
                    };
                    let path_cold = unsafe {
                        let ptr = self.paths_cold.as_ptr().add(path_idx) as *mut PathCold;
                        &mut *ptr
                    };
                    if path.is_valid()
                        && path.was_node_active_before(
                            path_cold,
                            self.tick,
                            path_dist,
                            path_local_idx,
                        )
                    {
                        NODE_SIGNAL_ACTIVE
                    } else {
                        NODE_SIGNAL_NONE
                    }
                } else {
                    NODE_SIGNAL_NONE
                }
            } else {
                back_node.last_signal
            };

            if back_last_signal == NODE_SIGNAL_ACTIVE {
                let is_blocker = back_node.type_id() == NODE_TYPE_BLOCKER;
                let blocked_link = cold.blocked_link;
                if is_blocker && blocked_link == node_idx {
                    blocked_count += 1;
                } else if !is_detector {
                    signals_count += 1;
                }
            }
        }

        let n = &mut self.nodes[node_idx as usize];
        n.signals_count = signals_count;
        n.blocked_count = blocked_count;
        if blocked_count > 0 {
            n.flags |= FLAG_IS_BLOCKED;
        } else {
            n.flags &= !FLAG_IS_BLOCKED;
        }
        n.flags |= FLAG_IS_UPDATED;

        self.mark_node_as_changed_non_temp(node_idx);
    }

    pub fn on_cycle_build(
        &mut self,
        cycle_idx: u32,
        cycle_length: u32,
        cycle_nodes: &[u32],
        cycle_heads: &[u32],
    ) {
        self.add_cycle(cycle_idx, cycle_length);
        if let Some(ref mut cycle_state) = self.cycles[cycle_idx as usize] {
            cycle_state.clear();
        }

        let mut chunks = Vec::new();
        for &node_idx in cycle_nodes {
            let (cycle_offset, chunk_idx, is_active) = {
                let node = &self.nodes[node_idx as usize];
                let cold = &self.cold_nodes[node_idx as usize];
                (
                    cold.cycle_offset,
                    cold.chunk_idx,
                    node.signal == NODE_SIGNAL_ACTIVE,
                )
            };

            if chunk_idx != u32::MAX && !chunks.contains(&chunk_idx) {
                chunks.push(chunk_idx);
            }

            if is_active {
                if let Some(ref mut cycle_state) = self.cycles[cycle_idx as usize] {
                    cycle_state.write_bit(self.tick, cycle_offset);
                }
            }

            let node = &mut self.nodes[node_idx as usize];
            node.signal = NODE_SIGNAL_NONE;
            node.last_signal = NODE_SIGNAL_NONE;
            node.flags &= !FLAG_IS_UPDATED;
            self.make_dirty_chunk(chunk_idx);
        }

        if let Some(ref mut cycle_state) = self.cycles[cycle_idx as usize] {
            cycle_state.chunks = chunks;
        }
        self.rebuild_cycle_chunks();

        let mut removed: HashSet<u32> = HashSet::new();
        for &node_idx in cycle_nodes {
            let cold = &self.cold_nodes[node_idx as usize];
            let is_head =
                cold.head_type != CYCLE_HEAD_TYPE_NONE && cold.head_type != CYCLE_HEAD_TYPE_READ;
            if is_head {
                self.mark_node_as_changed_non_temp(node_idx);
            } else {
                removed.insert(node_idx);
            }
        }

        if !removed.is_empty() {
            self.changed_nodes.retain(|x| !removed.contains(x));
            self.temp_changed_nodes.retain(|x| !removed.contains(x));
            for &node_idx in &removed {
                self.nodes[node_idx as usize].flags &= !FLAG_IS_CHANGED;
                self.in_changed_list[(node_idx >> 6) as usize] &= !(1u64 << (node_idx & 63));
            }
        }

        for &head_idx in cycle_heads {
            let head_cold = &self.cold_nodes[head_idx as usize];
            if head_cold.cycle_idx == cycle_idx {
                continue;
            }
            if head_cold.head_type != CYCLE_HEAD_TYPE_NONE {
                self.mark_node_as_changed_non_temp(head_idx);
            }
        }

        let mut external_affected = HashSet::new();
        let cycle_nodes_set: HashSet<u32> = cycle_nodes.iter().copied().collect();

        for &node_idx in cycle_nodes {
            let node = &self.nodes[node_idx as usize];
            let count = node.links_count as usize;
            for &link_idx in &self.node_links[node_idx as usize][..count] {
                if !cycle_nodes_set.contains(&link_idx) {
                    external_affected.insert(link_idx);
                }
            }
        }

        for &head_idx in cycle_heads {
            external_affected.insert(head_idx);
            let node = &self.nodes[head_idx as usize];
            let count = node.links_count as usize;
            for &link_idx in &self.node_links[head_idx as usize][..count] {
                external_affected.insert(link_idx);
            }
        }

        for affected_idx in external_affected {
            self.full_node_state_calculate(affected_idx);
        }

        for &h in cycle_heads {
            if self.cold_nodes[h as usize].cycle_idx != cycle_idx {
                continue;
            }
            let base_type = self.cold_nodes[h as usize].head_type & CYCLE_HEAD_TYPE_MASK;
            if base_type == CYCLE_HEAD_TYPE_NONE || base_type == CYCLE_HEAD_TYPE_READ {
                continue;
            }
            let h_offset = self.cold_nodes[h as usize].cycle_offset;
            let mut collides = false;
            for &other in cycle_heads {
                let o_cold = &self.cold_nodes[other as usize];
                if o_cold.cycle_idx == cycle_idx
                    && (o_cold.head_type & CYCLE_HEAD_TYPE_MASK) == CYCLE_HEAD_TYPE_READ
                    && o_cold.cycle_offset == h_offset
                {
                    collides = true;
                    break;
                }
            }
            self.cold_nodes[h as usize].head_type = if collides {
                base_type | CYCLE_HEAD_FLAG_DEFER
            } else {
                base_type
            };
        }

        let clears_in_cycle = cycle_heads
            .iter()
            .filter(|&&h| {
                (self.cold_nodes[h as usize].head_type & CYCLE_HEAD_TYPE_MASK)
                    == CYCLE_HEAD_TYPE_CLEAR
            })
            .count();
        self.total_clear_heads += clears_in_cycle;
        if self.deferred_clears.capacity() < self.total_clear_heads {
            self.deferred_clears
                .reserve(self.total_clear_heads - self.deferred_clears.capacity());
        }
        self.complex_cycles_dirty = true;
    }

    pub fn on_cycle_dismantle(&mut self, cycle_idx: u32, cycle_nodes: &[u32], cycle_heads: &[u32]) {
        let clears_in_cycle = cycle_heads
            .iter()
            .filter(|&&h| {
                (self.cold_nodes[h as usize].head_type & CYCLE_HEAD_TYPE_MASK)
                    == CYCLE_HEAD_TYPE_CLEAR
            })
            .count();
        self.total_clear_heads = self.total_clear_heads.saturating_sub(clears_in_cycle);
        for &node_idx in cycle_nodes {
            let idx = node_idx as usize;
            let chunk_idx = self.cold_nodes[idx].chunk_idx;
            let cycle_offset = self.cold_nodes[idx].cycle_offset;

            let is_active = if let Some(Some(ref cycle_state)) = self.cycles.get(cycle_idx as usize)
            {
                cycle_state.get_bit(self.tick, cycle_offset)
            } else {
                false
            };

            let node = &mut self.nodes[idx];
            if is_active {
                node.signal = NODE_SIGNAL_ACTIVE;
                node.last_signal = NODE_SIGNAL_NONE;
            } else {
                node.signal = NODE_SIGNAL_NONE;
                node.last_signal = NODE_SIGNAL_NONE;
            }

            let cold = &mut self.cold_nodes[idx];
            cold.is_in_cycle = false;
            cold.cycle_idx = 0;
            cold.cycle_offset = 0;

            self.make_dirty_chunk(chunk_idx);
            self.mark_node_as_changed_non_temp(node_idx);
        }

        for &head_idx in cycle_heads {
            let cold = &mut self.cold_nodes[head_idx as usize];
            if cold.cycle_idx == cycle_idx {
                cold.cycle_idx = 0;
                cold.cycle_offset = 0;
                cold.head_type = CYCLE_HEAD_TYPE_NONE;
                cold.is_in_cycle = false;
                self.nodes[head_idx as usize].flags &= !(FLAG_IS_CYCLE_HEAD | FLAG_IS_READ_HEAD);
            }
        }

        self.remove_cycle(cycle_idx);
        self.rebuild_cycle_chunks();

        let mut affected_nodes = HashSet::new();
        for &node_idx in cycle_nodes {
            let node = &self.nodes[node_idx as usize];
            let count = node.links_count as usize;
            for &link_idx in &self.node_links[node_idx as usize][..count] {
                affected_nodes.insert(link_idx);
            }
        }
        for &head_idx in cycle_heads {
            affected_nodes.insert(head_idx);
            let node = &self.nodes[head_idx as usize];
            let count = node.links_count as usize;
            for &link_idx in &self.node_links[head_idx as usize][..count] {
                affected_nodes.insert(link_idx);
            }
        }

        for affected_idx in affected_nodes {
            self.full_node_state_calculate(affected_idx);
        }
        self.complex_cycles_dirty = true;
    }

    pub fn has_dead_end_in_flight(&mut self) -> bool {
        if !self.has_paths {
            return false;
        }
        let tick = self.tick;
        for idx in 0..self.paths.len() {
            let path = &mut self.paths[idx];
            if path.is_valid()
                && self.paths_cold[idx].targets_count == 0
                && path.has_in_flight(&mut self.paths_cold[idx], tick)
            {
                return true;
            }
        }
        false
    }

    pub fn is_active_path_entry_for_source(&self, source_idx: u32, target_idx: u32) -> bool {
        let s_idx = source_idx as usize;
        if s_idx >= self.node_paths_count.len() {
            return false;
        }
        let cnt = self.node_paths_count[s_idx] as usize;
        for i in 0..cnt {
            let p_idx = self.node_paths[s_idx][i] as usize;
            if p_idx < self.paths.len() && self.paths[p_idx].is_valid() {
                let path_cold = &self.paths_cold[p_idx];
                let e_cnt = path_cold.entry_nodes_count as usize;
                for j in 0..e_cnt {
                    if path_cold.entry_nodes[j] == target_idx {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn compact_path_targets(&mut self) {
        let mut new_targets =
            Vec::with_capacity(self.all_path_targets.len() - self.dead_path_targets);
        for (i, path) in self.paths.iter_mut().enumerate() {
            if !path.is_valid() {
                continue;
            }
            let cold = &mut self.paths_cold[i];
            let old_start = cold.targets_start as usize;
            let count = cold.targets_count as usize;
            let new_start = new_targets.len() as u32;
            new_targets.extend_from_slice(&self.all_path_targets[old_start..old_start + count]);
            cold.targets_start = new_start;
            if (path.flags & PATH_FLAG_SINGLE) == 0 {
                path.target_or_start = new_start;
            }
        }
        self.all_path_targets = new_targets;
        self.dead_path_targets = 0;
    }

    fn schedule_path_initial_events(&mut self, path_idx: u32, source_was_on: bool) {
        let current_tick = self.tick;
        let idx = path_idx as usize;
        let targets_start = self.paths_cold[idx].targets_start as usize;
        let targets_count = self.paths_cold[idx].targets_count as usize;
        let has_init = self.paths_cold[idx].has_init_state;

        if !has_init && !source_was_on {
            return;
        }

        for t_i in 0..targets_count {
            let pt = self.all_path_targets[targets_start + t_i];
            let leaf_local_idx = self.paths_cold[idx].target_leaves[t_i] as usize;
            let d = self.paths_cold[idx].topology[leaf_local_idx].dist as u64;
            let mut prev = if has_init {
                self.paths_cold[idx].topology[leaf_local_idx].init_last
            } else {
                false
            };

            if has_init {
                let mut cur_local = leaf_local_idx;
                for m in 0..d {
                    let cur = self.paths_cold[idx].topology[cur_local].init_sig;
                    if cur != prev {
                        self.time_wheel.schedule_for_path(
                            path_idx,
                            pt.target_node,
                            cur,
                            current_tick + m,
                        );
                        prev = cur;
                    }
                    cur_local = self.paths_cold[idx].topology[cur_local].parent_local_idx as usize;
                }
            }

            if source_was_on != prev {
                self.time_wheel.schedule_for_path(
                    path_idx,
                    pt.target_node,
                    source_was_on,
                    current_tick + d,
                );
            }
        }
    }

    fn reconcile_target_node(&mut self, node_idx: u32) {
        let idx = node_idx as usize;
        if idx >= self.nodes.len() || self.cold_nodes[idx].is_in_path {
            return;
        }
        let node_type = self.nodes[idx].type_id();
        if node_type == NODE_TYPE_EMPTY {
            return;
        }
        let is_detector = node_type == NODE_TYPE_DETECTOR;

        let mut signals_count = 0u8;
        let mut blocked_count = 0u8;

        if is_detector {
            if let Some(detected_idx) = self.detected_links[idx] {
                let det_cold = &self.cold_nodes[detected_idx as usize];
                let is_on = if det_cold.is_in_path {
                    let p_idx = det_cold.path_idx as usize;
                    if p_idx < self.paths.len() && self.paths[p_idx].is_valid() {
                        let path = unsafe {
                            let ptr = self.paths.as_ptr().add(p_idx) as *mut PathHot;
                            &mut *ptr
                        };
                        let path_cold = unsafe {
                            let ptr = self.paths_cold.as_ptr().add(p_idx) as *mut PathCold;
                            &mut *ptr
                        };
                        path.was_node_active_before(
                            path_cold,
                            self.tick,
                            det_cold.path_distance,
                            det_cold.path_local_idx,
                        )
                    } else {
                        false
                    }
                } else {
                    self.nodes[detected_idx as usize].last_signal != NODE_SIGNAL_NONE
                };
                signals_count = is_on as u8;
            }
        }

        let back_links = &self.back_links[idx];
        for &back_idx in back_links {
            let back_node = &self.nodes[back_idx as usize];
            let cold = &self.cold_nodes[back_idx as usize];
            let head_type = cold.head_type;
            if head_type != CYCLE_HEAD_TYPE_NONE
                && head_type != CYCLE_HEAD_TYPE_READ
                && back_node.links_count == 0
            {
                continue;
            }

            let back_last_signal = if cold.is_in_path {
                let p_idx = cold.path_idx as usize;
                if p_idx < self.paths.len() && self.paths[p_idx].is_valid() {
                    let path = unsafe {
                        let ptr = self.paths.as_ptr().add(p_idx) as *mut PathHot;
                        &mut *ptr
                    };
                    let path_cold = unsafe {
                        let ptr = self.paths_cold.as_ptr().add(p_idx) as *mut PathCold;
                        &mut *ptr
                    };
                    if path.was_node_active_before(
                        path_cold,
                        self.tick,
                        cold.path_distance,
                        cold.path_local_idx,
                    ) {
                        NODE_SIGNAL_ACTIVE
                    } else {
                        NODE_SIGNAL_NONE
                    }
                } else {
                    NODE_SIGNAL_NONE
                }
            } else {
                back_node.last_signal
            };

            if back_last_signal == NODE_SIGNAL_ACTIVE {
                let is_blocker = back_node.type_id() == NODE_TYPE_BLOCKER;
                if is_blocker && cold.blocked_link == node_idx {
                    blocked_count += 1;
                } else if !is_detector {
                    signals_count += 1;
                }
            }
        }

        let n = &mut self.nodes[idx];
        if n.signals_count != signals_count || n.blocked_count != blocked_count {
            n.signals_count = signals_count;
            n.blocked_count = blocked_count;
            if blocked_count > 0 {
                n.flags |= FLAG_IS_BLOCKED;
            } else {
                n.flags &= !FLAG_IS_BLOCKED;
            }
            n.flags |= FLAG_IS_UPDATED;
            self.mark_node_as_changed_non_temp(node_idx);
        }
    }

    pub fn set_node_signal_in_path(&mut self, node_idx: u32, signal: u8) {
        let cold = self.cold_nodes[node_idx as usize];
        let path_idx = cold.path_idx;
        let p_idx = path_idx as usize;
        if p_idx >= self.paths.len() || !self.paths[p_idx].is_valid() {
            return;
        }

        let target_local = cold.path_local_idx as usize;
        let new_active = signal == NODE_SIGNAL_ACTIVE;
        let current_tick = self.tick;

        let cur_active = self.paths[p_idx].node_signal_at(
            &mut self.paths_cold[p_idx],
            current_tick,
            cold.path_distance,
            cold.path_local_idx,
        );
        if cur_active == new_active {
            return;
        }

        let topo_len = self.paths_cold[p_idx].topology.len();
        if target_local >= topo_len {
            return;
        }
        let mut materialized = Vec::with_capacity(topo_len);
        for i in 0..topo_len {
            let d = self.paths_cold[p_idx].topology[i].dist;
            let sig = self.paths[p_idx].node_signal_at(
                &mut self.paths_cold[p_idx],
                current_tick,
                d,
                i as u32,
            );
            let last = self.paths[p_idx].was_node_active_before(
                &mut self.paths_cold[p_idx],
                current_tick,
                d,
                i as u32,
            );
            materialized.push((sig, last));
        }

        let source_idx = self.paths_cold[p_idx].source_idx;
        let is_detector_entry = self.paths[p_idx].is_detector_entry();
        let source_was_on = if (source_idx as usize) < self.nodes.len() {
            let s = self.nodes[source_idx as usize].last_signal;
            if is_detector_entry {
                s != NODE_SIGNAL_NONE
            } else {
                s == NODE_SIGNAL_ACTIVE
            }
        } else {
            false
        };

        let path = &mut self.paths[p_idx];
        let path_cold = &mut self.paths_cold[p_idx];
        for i in 0..topo_len {
            path_cold.topology[i].init_sig = materialized[i].0;
            path_cold.topology[i].init_last = materialized[i].1;
        }
        path_cold.topology[target_local].init_sig = new_active;
        path_cold.build_tick = current_tick;
        path_cold.head = 0;
        path_cold.tail = 0;
        path_cold.has_init_state = path_cold.topology.iter().any(|n| n.init_sig || n.init_last);
        path.set_input_active(source_was_on);
        path.last_on_tick = if source_was_on {
            current_tick
        } else {
            u64::MAX
        };

        self.cancel_path_events(path_idx);
        self.schedule_path_initial_events(path_idx, source_was_on);
    }

    fn cancel_path_events(&mut self, path_idx: u32) {
        let idx = path_idx as usize;
        if idx >= self.paths.len() || !self.paths[idx].is_valid() {
            return;
        }
        let targets: Vec<u32> = {
            let path = &self.paths[idx];
            let cold = &self.paths_cold[idx];
            let tc = cold.targets_count as usize;
            if tc == 0 {
                return;
            }
            if tc == 1 && (path.flags & PATH_FLAG_SINGLE) != 0 {
                vec![path.target_or_start]
            } else {
                let start = cold.targets_start as usize;
                self.all_path_targets[start..start + tc]
                    .iter()
                    .map(|pt| pt.target_node)
                    .collect()
            }
        };

        self.time_wheel.cancel_targets(&targets);

        let current_tick = self.tick;
        let paths_len = self.paths.len();
        for other_idx in 0..paths_len {
            if other_idx == idx || !self.paths[other_idx].is_valid() {
                continue;
            }
            let tc = self.paths_cold[other_idx].targets_count as usize;
            let ts = self.paths_cold[other_idx].targets_start as usize;
            for t_i in 0..tc {
                if ts + t_i >= self.all_path_targets.len()
                    || t_i >= self.paths_cold[other_idx].target_leaves.len()
                {
                    break;
                }
                let pt = self.all_path_targets[ts + t_i];
                if !targets.contains(&pt.target_node) {
                    continue;
                }
                let leaf_local_idx = self.paths_cold[other_idx].target_leaves[t_i] as usize;
                if leaf_local_idx >= self.paths_cold[other_idx].topology.len() {
                    continue;
                }
                let d = self.paths_cold[other_idx].topology[leaf_local_idx].dist as u64;
                let p_hot = &mut self.paths[other_idx];
                let p_cold = &mut self.paths_cold[other_idx];

                let mut prev = if current_tick == 0 {
                    if p_cold.has_init_state {
                        p_cold.topology[leaf_local_idx].init_last
                    } else {
                        false
                    }
                } else {
                    let leaf_dist = p_cold.topology[leaf_local_idx].dist;
                    p_hot.node_signal_at(p_cold, current_tick - 1, leaf_dist, leaf_local_idx as u32)
                };

                let mut cur_local = leaf_local_idx;
                for m in 0..d {
                    if cur_local >= p_cold.topology.len() {
                        break;
                    }
                    let cur_dist = p_cold.topology[cur_local].dist;
                    let cur =
                        p_hot.node_signal_at(p_cold, current_tick, cur_dist, cur_local as u32);
                    if cur != prev {
                        self.time_wheel.schedule_for_path(
                            other_idx as u32,
                            pt.target_node,
                            cur,
                            current_tick + m,
                        );
                        prev = cur;
                    }
                    cur_local = p_cold.topology[cur_local].parent_local_idx as usize;
                }

                let entry_active = p_hot.input_active();
                if entry_active != prev {
                    self.time_wheel.schedule_for_path(
                        other_idx as u32,
                        pt.target_node,
                        entry_active,
                        current_tick + d,
                    );
                }
            }
        }
    }

    pub fn on_path_build(
        &mut self,
        path_idx: u32,
        source_idx: u32,
        max_delay: u32,
        targets: &[PathTarget],
        internal_nodes: &[PathInternalNode],
    ) {
        if internal_nodes.is_empty() || (source_idx as usize) >= self.nodes.len() {
            return;
        }

        let idx = path_idx as usize;
        if idx < self.paths.len() && self.paths[idx].is_valid() {
            self.cancel_path_events(path_idx);
            self.dead_path_targets += self.paths_cold[idx].targets_count as usize;
            self.paths[idx] = PathHot::empty();
            self.paths_cold[idx] = PathCold::empty();
        }

        let mut internal_map = HashMap::with_capacity(internal_nodes.len());
        let mut computed_max_delay = max_delay;
        for (local_i, &node) in internal_nodes.iter().enumerate() {
            let n_idx = node.node_idx as usize;
            if node.dist == 0
                || node.node_idx == source_idx
                || n_idx >= self.nodes.len()
                || self.cold_nodes[n_idx].is_in_path
            {
                return;
            }
            if internal_map.insert(node.node_idx, local_i).is_some() {
                return;
            }
            if node.dist > computed_max_delay {
                computed_max_delay = node.dist;
            }
        }

        let source_type = self.nodes[source_idx as usize].type_id();
        let source_blocked_link = self.cold_nodes[source_idx as usize].blocked_link;
        let mut entry_nodes = [0u32; 4];
        let mut entry_nodes_count = 0usize;
        let mut is_detector_entry = false;

        for &node in internal_nodes {
            if node.dist == 1 {
                if source_type == NODE_TYPE_BLOCKER && node.node_idx == source_blocked_link {
                    return;
                }
                let node_is_det = self.nodes[node.node_idx as usize].type_id()
                    == NODE_TYPE_DETECTOR
                    && self.detected_links[node.node_idx as usize] == Some(source_idx)
                    && source_type != NODE_TYPE_BLOCKER;
                if entry_nodes_count == 0 {
                    is_detector_entry = node_is_det;
                } else if is_detector_entry != node_is_det {
                    return;
                }
                if entry_nodes_count < 4 {
                    entry_nodes[entry_nodes_count] = node.node_idx;
                    entry_nodes_count += 1;
                }
            }
        }
        if entry_nodes_count == 0 {
            return;
        }

        let mut topology = Vec::with_capacity(internal_nodes.len());
        let mut has_any_init = false;
        for &node in internal_nodes {
            let n_idx = node.node_idx as usize;
            let parent_local_idx = if node.dist == 1 {
                u32::MAX
            } else if self.nodes[n_idx].type_id() == NODE_TYPE_DETECTOR {
                self.detected_links[n_idx]
                    .and_then(|p| internal_map.get(&p).copied())
                    .map(|v| v as u32)
                    .unwrap_or(u32::MAX)
            } else {
                let mut found = u32::MAX;
                for &b in &self.back_links[n_idx] {
                    if let Some(&b_local) = internal_map.get(&b) {
                        if internal_nodes[b_local].dist + 1 == node.dist {
                            found = b_local as u32;
                            break;
                        }
                    }
                }
                found
            };
            if node.dist > 1 && parent_local_idx == u32::MAX {
                return;
            }
            let n = &self.nodes[n_idx];
            let init_sig = n.signal == NODE_SIGNAL_ACTIVE;
            let init_last = n.last_signal == NODE_SIGNAL_ACTIVE;
            if init_sig || init_last {
                has_any_init = true;
            }
            topology.push(PathTopologyNode {
                node_idx: node.node_idx,
                parent_local_idx,
                dist: node.dist,
                init_sig,
                init_last,
            });
        }

        let mut physical_exits: Vec<(u32, u32, u32)> = Vec::with_capacity(targets.len());
        for (local_i, &node) in internal_nodes.iter().enumerate() {
            let n_idx = node.node_idx as usize;
            let l_cnt = self.nodes[n_idx].links_count as usize;
            for k in 0..l_cnt {
                let target = self.node_links[n_idx][k];
                if !internal_map.contains_key(&target) {
                    physical_exits.push((local_i as u32, target, node.dist));
                }
            }
            let d_cnt = self.nodes[n_idx].detectors_count as usize;
            for k in 0..d_cnt {
                let det = self.cold_nodes[n_idx].detectors[k];
                if !internal_map.contains_key(&det) {
                    physical_exits.push((local_i as u32, det, node.dist));
                }
            }
        }

        let mut used_exit = vec![false; physical_exits.len()];
        let mut matched_targets = Vec::with_capacity(targets.len());
        let mut target_leaves = Vec::with_capacity(targets.len());
        for &pt in targets {
            debug_assert!((pt.delay as usize) < WHEEL_SIZE);
            if pt.delay == 0 {
                continue;
            }
            for (e_i, &(leaf_local, exit_target, exit_dist)) in physical_exits.iter().enumerate() {
                if !used_exit[e_i] && exit_target == pt.target_node && exit_dist == pt.delay {
                    used_exit[e_i] = true;
                    matched_targets.push(pt);
                    target_leaves.push(leaf_local);
                    if pt.delay > computed_max_delay {
                        computed_max_delay = pt.delay;
                    }
                    break;
                }
            }
        }
        if !targets.is_empty() && matched_targets.is_empty() {
            return;
        }

        self.has_paths = true;
        if idx >= self.paths.len() {
            self.paths.resize_with(idx + 1, PathHot::empty);
            self.paths_cold.resize_with(idx + 1, PathCold::empty);
        }

        let targets_start = self.all_path_targets.len() as u32;
        let targets_count = matched_targets.len() as u32;
        let single_target = if targets_count == 1 {
            Some(matched_targets[0])
        } else {
            None
        };
        self.all_path_targets.extend_from_slice(&matched_targets);

        let src_last = self.nodes[source_idx as usize].last_signal;
        let source_was_on = if is_detector_entry {
            src_last != NODE_SIGNAL_NONE
        } else {
            src_last == NODE_SIGNAL_ACTIVE
        };

        let (mut path_hot, mut path_cold) = PathHot::new_pair(
            path_idx,
            source_idx,
            computed_max_delay,
            targets_start,
            targets_count,
            single_target,
        );
        path_cold.build_tick = self.tick;
        path_hot.set_detector_entry(is_detector_entry);
        path_cold.has_init_state = has_any_init;
        path_cold.entry_nodes = entry_nodes;
        path_cold.entry_nodes_count = entry_nodes_count as u8;
        path_hot.set_input_active(source_was_on);
        path_hot.last_on_tick = if source_was_on { self.tick } else { u64::MAX };
        path_cold.topology = topology;
        path_cold.target_leaves = target_leaves;

        let s_idx = source_idx as usize;
        if s_idx < self.node_paths.len() {
            let cnt = self.node_paths_count[s_idx] as usize;
            let mut found = false;
            for i in 0..cnt {
                if self.node_paths[s_idx][i] == path_idx {
                    found = true;
                    break;
                }
            }
            if !found && cnt < 8 {
                self.node_paths[s_idx][cnt] = path_idx;
                self.node_paths_count[s_idx] += 1;
            }
        }
        self.nodes[s_idx].flags |= FLAG_IS_PATH_SOURCE;

        {
            let source_links = &mut self.node_links[s_idx];
            let source_node = &mut self.nodes[s_idx];
            let mut new_links = [0u32; 4];
            let mut new_count = 0;
            for i in 0..source_node.links_count as usize {
                let l = source_links[i];
                if !entry_nodes[..entry_nodes_count].contains(&l) {
                    new_links[new_count] = l;
                    new_count += 1;
                }
            }
            *source_links = new_links;
            source_node.links_count = new_count as u8;

            let cold = &mut self.cold_nodes[s_idx];
            let mut new_detectors = [0u32; 4];
            let mut new_det_count = 0;
            for i in 0..source_node.detectors_count as usize {
                let d = cold.detectors[i];
                if !entry_nodes[..entry_nodes_count].contains(&d) {
                    new_detectors[new_det_count] = d;
                    new_det_count += 1;
                }
            }
            cold.detectors = new_detectors;
            source_node.detectors_count = new_det_count as u8;
        }

        for i in 0..entry_nodes_count {
            let fn_idx = entry_nodes[i] as usize;
            if fn_idx < self.back_links.len() {
                self.back_links[fn_idx].retain(|&x| x != source_idx);
            }
        }

        if !self.changed_nodes.is_empty() || !self.temp_changed_nodes.is_empty() {
            self.changed_needs_prune = true;
        }

        for (local_i, &node) in internal_nodes.iter().enumerate() {
            let node_idx = node.node_idx;
            let n_idx = node_idx as usize;
            let word = (node_idx >> 6) as usize;
            let bit = 1u64 << (node_idx & 63);
            if word < self.in_changed_list.len() {
                self.in_changed_list[word] &= !bit;
            }
            let n = &mut self.nodes[n_idx];
            n.flags &= !(FLAG_IS_CHANGED | FLAG_IS_UPDATED);
            n.signal = NODE_SIGNAL_NONE;
            n.last_signal = NODE_SIGNAL_NONE;
            n.signals_count = 0;

            let cold = &mut self.cold_nodes[n_idx];
            cold.is_in_path = true;
            cold.path_idx = path_idx;
            cold.path_distance = node.dist;
            cold.path_local_idx = local_i as u32;
            let chunk_idx = cold.chunk_idx;

            if (chunk_idx as usize) < self.chunks.len() {
                self.make_dirty_chunk(chunk_idx);
            }
        }

        self.paths[idx] = path_hot;
        self.paths_cold[idx] = path_cold;
        self.schedule_path_initial_events(path_idx, source_was_on);
        self.complex_cycles_dirty = true;
    }

    pub fn on_path_dismantle(
        &mut self,
        path_idx: u32,
        source_idx: u32,
        internal_nodes: &[u32],
        targets: &[u32],
        source_links: &[u32],
        source_detectors: &[u32],
    ) {
        let idx = path_idx as usize;
        let mut restored_states: Vec<(u32, bool, bool)> = Vec::with_capacity(internal_nodes.len());

        if idx < self.paths.len() && self.paths[idx].is_valid() {
            let current_tick = self.tick;
            for &node_idx in internal_nodes {
                let cold = self.cold_nodes[node_idx as usize];
                let is_active = self.paths[idx].node_signal_at(
                    &mut self.paths_cold[idx],
                    current_tick,
                    cold.path_distance,
                    cold.path_local_idx,
                );
                let was_active = self.paths[idx].was_node_active_before(
                    &mut self.paths_cold[idx],
                    current_tick,
                    cold.path_distance,
                    cold.path_local_idx,
                );
                restored_states.push((node_idx, is_active, was_active));
            }

            self.cancel_path_events(path_idx);

            self.dead_path_targets += self.paths_cold[idx].targets_count as usize;
            self.paths[idx] = PathHot::empty();
            self.paths_cold[idx] = PathCold::empty();
            self.has_paths = self.paths.iter().any(|p| p.is_valid());
            if self.dead_path_targets > 256
                && self.dead_path_targets * 2 >= self.all_path_targets.len()
            {
                self.compact_path_targets();
            }
        } else {
            for &node_idx in internal_nodes {
                restored_states.push((node_idx, false, false));
            }
        }

        let s_idx = source_idx as usize;
        if s_idx < self.node_paths.len() {
            let cnt = self.node_paths_count[s_idx] as usize;
            let mut new_cnt = 0;
            for i in 0..cnt {
                let p = self.node_paths[s_idx][i];
                if p != path_idx {
                    self.node_paths[s_idx][new_cnt] = p;
                    new_cnt += 1;
                }
            }
            self.node_paths_count[s_idx] = new_cnt as u8;
            if new_cnt == 0 && s_idx < self.nodes.len() {
                self.nodes[s_idx].flags &= !FLAG_IS_PATH_SOURCE;
            }
        }

        if s_idx < self.nodes.len() {
            let mut filtered_links = [0u32; 4];
            let mut count = 0usize;
            for &l in source_links {
                if count < 4 && !self.is_active_path_entry_for_source(source_idx, l) {
                    filtered_links[count] = l;
                    count += 1;
                }
            }

            self.update_node_back_links(source_idx, &filtered_links[..count]);

            self.node_links[s_idx] = filtered_links;
            self.nodes[s_idx].links_count = count as u8;

            let mut filtered_dets = [0u32; 4];
            let mut det_count = 0usize;
            for &d in source_detectors {
                if det_count < 4 && !self.is_active_path_entry_for_source(source_idx, d) {
                    filtered_dets[det_count] = d;
                    det_count += 1;
                }
            }
            self.cold_nodes[s_idx].detectors = filtered_dets;
            self.nodes[s_idx].detectors_count = det_count as u8;
        }

        for &(node_idx, is_active, was_active) in &restored_states {
            let n_idx = node_idx as usize;
            if n_idx < self.cold_nodes.len() {
                let cold = &mut self.cold_nodes[n_idx];
                cold.is_in_path = false;
                cold.path_idx = u32::MAX;
                cold.path_distance = 0;
                cold.path_local_idx = 0;
            }

            if n_idx < self.nodes.len() {
                let is_empty = self.nodes[n_idx].type_id() == NODE_TYPE_EMPTY;
                let active = !is_empty && is_active;
                let prev_active = !is_empty && was_active;
                let chunk_idx = {
                    let n = &mut self.nodes[n_idx];
                    n.signal = if active {
                        NODE_SIGNAL_ACTIVE
                    } else {
                        NODE_SIGNAL_NONE
                    };
                    n.last_signal = if prev_active {
                        NODE_SIGNAL_ACTIVE
                    } else {
                        NODE_SIGNAL_NONE
                    };
                    n.flags |= FLAG_IS_UPDATED;
                    self.cold_nodes[n_idx].chunk_idx
                };
                if (chunk_idx as usize) < self.chunks.len() {
                    self.make_dirty_chunk(chunk_idx);
                }
                if active != prev_active {
                    self.mark_node_as_changed_non_temp(node_idx);
                }
            }
        }

        for &node_idx in internal_nodes {
            self.full_node_state_calculate(node_idx);
        }

        let mut seen_targets = HashSet::with_capacity(targets.len());
        for &target_idx in targets {
            if seen_targets.insert(target_idx) {
                self.reconcile_target_node(target_idx);
            }
        }
        self.complex_cycles_dirty = true;
    }
}
