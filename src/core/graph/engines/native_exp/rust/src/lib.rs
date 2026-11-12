#![allow(static_mut_refs, dead_code, unused_variables)]

pub mod chunk;
pub mod consts;
pub mod cycle;
pub mod node;
pub mod path;
pub mod rng;
pub mod serialization;
pub mod state;
pub mod time_wheel;

use consts::*;
use path::{PathInternalNode, PathTarget};
use serialization::{deserialize_state, serialize_state};
use state::get_state;

static mut STAGING_BUFFER: [u32; 1048576] = [0; 1048576];
static mut SERIALIZED_BUFFER: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn get_staging_buffer_ptr() -> *mut u32 {
    unsafe { STAGING_BUFFER.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn init() {
    let state = get_state();
    state.clear();
}

#[no_mangle]
pub extern "C" fn clear() {
    init();
}

#[no_mangle]
pub extern "C" fn set_seed(seed: u32) {
    let state = get_state();
    state.seed = seed;
}

#[no_mangle]
pub extern "C" fn register_chunk_export(chunk_idx: u32, x: i32, y: i32) {
    get_state().register_chunk(chunk_idx, x, y);
}

#[no_mangle]
pub extern "C" fn update_node_state(
    node_idx: u32,
    pos_hash: u32,
    node_type: u8,
    is_entry_point: i32,
    is_additional_update: i32,
    cycle_idx: i32,
    cycle_offset: u32,
    head_type: u8,
    chunk_idx: u32,
    local_idx: u32,
    links_count: u32,
    detectors_count: u32,
    detected_link: i32,
    blocked_link: i32,
) {
    let state = get_state();
    state.ensure_node_capacity((node_idx + 1) as usize);
    if chunk_idx != u32::MAX {
        state.ensure_chunk_capacity((chunk_idx + 1) as usize);
    }

    let mut links = [0u32; 4];
    let mut detectors = [0u32; 4];
    let safe_links_count = (links_count as usize).min(4);
    let safe_detectors_count = (detectors_count as usize).min(4);

    unsafe {
        let ptr = STAGING_BUFFER.as_ptr();
        for i in 0..safe_links_count {
            links[i] = *ptr.add(i);
        }
        for i in 0..safe_detectors_count {
            detectors[i] = *ptr.add(links_count as usize + i);
        }
    }

    state.update_node_back_links(node_idx, &links[..safe_links_count]);

    let existing_flags = state.nodes[node_idx as usize].flags;
    let mut flags = existing_flags & (FLAG_IS_UPDATED | FLAG_IS_BLOCKED | FLAG_IS_BREAKPOINT | FLAG_IS_PATH_SOURCE);

    let node = &mut state.nodes[node_idx as usize];
    node.set_type_id(node_type);

    let cold = &mut state.cold_nodes[node_idx as usize];
    cold.pos_hash = pos_hash;
    cold.is_entry_point = is_entry_point != 0;
    if is_entry_point != 0 {
        flags |= FLAG_IS_UPDATED;
    }
    if is_additional_update != 0 {
        flags |= FLAG_IS_ADDITIONAL_UPDATE;
    }
    if cycle_idx >= 0 {
        state.has_cycles = true;
        cold.cycle_idx = cycle_idx as u32;
        cold.cycle_offset = cycle_offset;
        cold.head_type = head_type;
        cold.is_in_cycle = true;
        if head_type != CYCLE_HEAD_TYPE_NONE && head_type != CYCLE_HEAD_TYPE_READ {
            flags |= FLAG_IS_CYCLE_HEAD;
        }
        if head_type == CYCLE_HEAD_TYPE_READ {
            flags |= FLAG_IS_READ_HEAD;
        }
    } else {
        cold.cycle_idx = 0;
        cold.cycle_offset = 0;
        cold.head_type = CYCLE_HEAD_TYPE_NONE;
        cold.is_in_cycle = false;
    }

    if node_type == NODE_TYPE_RANDOM
        || node_type == NODE_TYPE_BUTTON
        || node_type == NODE_TYPE_DIRECTIONAL_BUTTON
    {
        flags |= FLAG_IS_REQUEUE_TYPE;
    }

    cold.chunk_idx = chunk_idx;
    if chunk_idx != u32::MAX
        && (local_idx as usize) < 256
        && (chunk_idx as usize) < state.chunks.len()
    {
        state.chunks[chunk_idx as usize].nodes[local_idx as usize] = if node_type == NODE_TYPE_EMPTY
        {
            u32::MAX
        } else {
            node_idx
        };
    }
    state.detected_links[node_idx as usize] = if detected_link >= 0 {
        Some(detected_link as u32)
    } else {
        None
    };

    cold.blocked_link = if blocked_link >= 0 {
        state.has_blockers = true;
        blocked_link as u32
    } else {
        u32::MAX
    };

    if node_type == NODE_TYPE_BLOCKER {
        state.has_blockers = true;
    }

    let old_links = state.node_links[node_idx as usize];
    let old_links_count = node.links_count.min(4) as usize;
    let old_detectors = cold.detectors;
    let old_detectors_count = node.detectors_count.min(4) as usize;

    state.node_links[node_idx as usize] = links;
    node.links_count = safe_links_count as u8;
    cold.detectors = detectors;
    node.detectors_count = safe_detectors_count as u8;

    node.flags = flags;

    state.mark_node_as_changed_non_temp(node_idx);

    let mut all_links = [u32::MAX; 17];
    let mut count = 0;

    let mut add = |idx: u32| {
        for i in 0..count {
            if all_links[i] == idx {
                return;
            }
        }

        all_links[count] = idx;
        count += 1;
    };

    add(node_idx);

    for &node in &links[..safe_links_count] {
        add(node);
    }
    for &node in &detectors[..safe_detectors_count] {
        add(node);
    }
    for &node in &old_links[..old_links_count] {
        add(node);
    }
    for &node in &old_detectors[..old_detectors_count] {
        add(node);
    }

    for &idx in &all_links[..count] {
        state.full_node_state_calculate(idx);
    }
}

#[no_mangle]
pub extern "C" fn set_node_breakpoint(node_idx: u32, is_breakpoint: bool) {
    let state = get_state();
    state.ensure_node_capacity(node_idx as usize + 1);

    let node = &mut state.nodes[node_idx as usize];

    if is_breakpoint {
        node.flags |= FLAG_IS_BREAKPOINT;
        state.break_points.push(node_idx);
    } else {
        node.flags &= !FLAG_IS_BREAKPOINT;
        let index = state.break_points.iter().position(|&x| x == node_idx);
        if let Some(index) = index {
            state.break_points.swap_remove(index);
        }
    }
}

#[no_mangle]
pub extern "C" fn ensure_node_capacity_export(count: u32) {
    get_state().ensure_node_capacity(count as usize);
}

#[no_mangle]
pub extern "C" fn ensure_chunk_capacity_export(count: u32) {
    get_state().ensure_chunk_capacity(count as usize);
}

#[no_mangle]
pub extern "C" fn reset_export() {
    let state = get_state();
    state.changed_nodes.clear();
    state.temp_changed_nodes.clear();
    state.in_changed_list.fill(0);
    state.has_external_marks = false;

    for node_idx in 0..state.nodes.len() {
        let node = &mut state.nodes[node_idx];
        node.signal = NODE_SIGNAL_NONE;
        node.last_signal = NODE_SIGNAL_NONE;
        node.signals_count = 0;
        node.blocked_count = 0;
        node.flags &= !(FLAG_IS_CHANGED | FLAG_IS_UPDATED | FLAG_IS_BLOCKED);

        let is_entry_point = state.cold_nodes[node_idx].is_entry_point;
        if is_entry_point {
            node.flags |= FLAG_IS_UPDATED;
            state.changed_nodes.push(node_idx as u32);
        }
    }

    for chunk_idx in 0..state.chunks.len() {
        state.chunks[chunk_idx].flags |= CHUNK_FLAG_IS_DIRTY;
    }

    for cycle in state.cycles.iter_mut() {
        if let Some(ref mut c) = cycle {
            c.clear();
        }
    }

    state.time_wheel.clear();
    for path in state.paths.iter_mut() {
        if path.is_valid() {
            path.clear();
        }
    }

    state.tick = 0;
    state.debug_active_nodes_stats = Default::default();
    state.debug_active_nodes.clear();
    state.debug_active_flags.clear();
}

#[no_mangle]
pub extern "C" fn run_tick() -> bool {
    let state = get_state();
    state.update_state();
    if state.debug_active_nodes_enabled {
        state.store_active_nodes_data();
    }
    if !state.break_points.is_empty() {
        state.check_breakpoints();
    }
    return state.break_point;
}

#[cold]
#[inline(never)]
fn run_many_ticks_debug(state: &mut state::GraphState, count: u32) -> bool {
    for _ in 0..count {
        state.update_state();
        state.store_active_nodes_data();
        if !state.break_points.is_empty() {
            state.check_breakpoints();
            if state.break_point {
                return true;
            }
        }
    }
    false
}

#[cold]
#[inline(never)]
fn run_many_ticks_breakpoints(state: &mut state::GraphState, count: u32) -> bool {
    for _ in 0..count {
        state.update_state();
        state.check_breakpoints();
        if state.break_point {
            return true;
        }
    }
    false
}

#[no_mangle]
pub extern "C" fn run_many_ticks(count: u32) -> bool {
    let state = get_state();
    if state.debug_active_nodes_enabled {
        return run_many_ticks_debug(state, count);
    }
    if state.break_points.is_empty() {
        state.run_ticks_fast(count);
        return false;
    }
    run_many_ticks_breakpoints(state, count)
}

#[no_mangle]
pub extern "C" fn set_debug_active_nodes_enabled(enabled: bool) {
    get_state().debug_active_nodes_enabled = enabled;
}

#[no_mangle]
pub extern "C" fn is_debug_active_nodes_enabled() -> bool {
    get_state().debug_active_nodes_enabled
}

#[no_mangle]
pub extern "C" fn reset_debug_active_nodes_data() {
    get_state().reset_active_nodes_debug_data();
}

#[no_mangle]
pub extern "C" fn get_debug_active_nodes_stats_ptr() -> *const f64 {
    let state = get_state();
    &state.debug_active_nodes_stats as *const state::DebugActiveNodesStats as *const f64
}

#[no_mangle]
pub extern "C" fn get_debug_active_nodes_count() -> u32 {
    get_state().debug_active_nodes.len() as u32
}

#[no_mangle]
pub extern "C" fn get_debug_active_nodes_ptr() -> *const u32 {
    get_state().debug_active_nodes.as_ptr()
}

#[no_mangle]
pub extern "C" fn get_debug_active_flags_ptr() -> *const u8 {
    get_state().debug_active_flags.as_ptr()
}

#[no_mangle]
pub extern "C" fn get_tick() -> f64 {
    get_state().tick as f64
}

#[no_mangle]
pub extern "C" fn get_breakpoint(do_reset: bool) -> i32 {
    let state = get_state();
    let old = state.break_point;
    if old {
        state.break_point = !do_reset;
        state.break_point_node as i32
    } else {
        -1
    }
}

#[no_mangle]
pub extern "C" fn is_changed() -> i32 {
    let state = get_state();
    if !state.changed_nodes.is_empty() || state.time_wheel.has_pending() {
        1
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn make_dirty_chunk_export(chunk_idx: u32) {
    get_state().make_dirty_chunk(chunk_idx);
}

#[no_mangle]
pub extern "C" fn mark_cycles_dirty_bulk_export() {
    get_state().mark_cycles_dirty_bulk();
}

#[no_mangle]
pub extern "C" fn mark_all_chunks_dirty() {
    let state = get_state();
    state.chunks.iter_mut().for_each(|chunk| {
        chunk.flags |= CHUNK_FLAG_IS_DIRTY;
    });
}

#[no_mangle]
pub extern "C" fn make_undirty_chunk_export(chunk_idx: u32) {
    get_state().make_undirty_chunk(chunk_idx);
}

#[no_mangle]
pub extern "C" fn get_node_signal_export(node_idx: u32) -> u8 {
    get_state().get_node_signal(node_idx)
}

#[no_mangle]
pub extern "C" fn get_node_signals_count_export(node_idx: u32) -> u8 {
    get_state().nodes[node_idx as usize].signals_count
}

#[no_mangle]
pub extern "C" fn get_node_links_count_export(node_idx: u32) -> u8 {
    get_state().nodes[node_idx as usize].links_count
}

#[no_mangle]
pub extern "C" fn get_node_link_export(node_idx: u32, link_idx: u32) -> u32 {
    get_state().node_links[node_idx as usize][link_idx as usize]
}

#[no_mangle]
pub extern "C" fn get_nodes_signals_bulk_export(count: u32) {
    let state = get_state();
    let ptr = unsafe { STAGING_BUFFER.as_mut_ptr() };
    let out_ptr = ptr as *mut u8;
    for i in 0..count as usize {
        let node_idx = unsafe { *ptr.add(i) };
        let sig = if node_idx == u32::MAX {
            NODE_SIGNAL_NONE
        } else {
            state.get_node_signal(node_idx)
        };
        unsafe {
            *out_ptr.add(i) = sig;
        }
    }
}

static mut CHUNK_INDICES_BUFFER: Vec<u32> = Vec::new();

#[no_mangle]
pub extern "C" fn get_chunks_signals_bulk_export(chunks_count: u32) {
    let state = get_state();
    let staging_ptr = unsafe { STAGING_BUFFER.as_mut_ptr() };
    let count = chunks_count as usize;
    unsafe {
        CHUNK_INDICES_BUFFER.clear();
        CHUNK_INDICES_BUFFER.reserve(count);
        let slice = std::slice::from_raw_parts(staging_ptr, count);
        CHUNK_INDICES_BUFFER.extend_from_slice(slice);
    }

    let out_ptr = staging_ptr as *mut u8;
    let mut offset = 0usize;
    for i in 0..count {
        let chunk_idx = unsafe { CHUNK_INDICES_BUFFER[i] as usize };
        if chunk_idx < state.chunks.len() {
            let chunk = &state.chunks[chunk_idx];
            for j in 0..256 {
                let node_idx = chunk.nodes[j];
                let sig = if node_idx == u32::MAX {
                    NODE_SIGNAL_NONE
                } else {
                    state.get_node_signal(node_idx)
                };
                unsafe {
                    *out_ptr.add(offset) = sig;
                }
                offset += 1;
            }
        } else {
            for _ in 0..256 {
                unsafe {
                    *out_ptr.add(offset) = NODE_SIGNAL_NONE;
                }
                offset += 1;
            }
        }
    }
}

fn collect_render_dirty_chunks() {
    let state = get_state();
    let count = state.nodes.len().min(state.render_signals.len());
    let nodes_ptr = state.nodes.as_ptr();
    let render_ptr = state.render_signals.as_mut_ptr();
    let chunks_ptr = state.chunks.as_mut_ptr();
    let chunks_len = state.chunks.len();

    for i in 0..count {
        let node = unsafe { &*nodes_ptr.add(i) };
        let current_signal = state.get_node_signal(i as u32);
        let last_render_signal = unsafe { *render_ptr.add(i) };

        if current_signal != last_render_signal {
            unsafe {
                *render_ptr.add(i) = current_signal;
                let chunk_idx = state.cold_nodes[i].chunk_idx as usize;
                if chunk_idx < chunks_len {
                    (*chunks_ptr.add(chunk_idx)).flags |= CHUNK_FLAG_IS_DIRTY;
                }
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn get_dirty_chunks_count() -> u32 {
    collect_render_dirty_chunks();
    let state = get_state();
    let mut count = 0;
    for chunk in &state.chunks {
        if (chunk.flags & CHUNK_FLAG_IS_DIRTY) != 0 {
            count += 1;
        }
    }
    count
}

#[no_mangle]
pub extern "C" fn copy_dirty_chunks(out_ptr: *mut u32, mark_undirty: i32) -> u32 {
    collect_render_dirty_chunks();
    let state = get_state();
    let mut offset = 0;
    for chunk_idx in 0..state.chunks.len() {
        if (state.chunks[chunk_idx].flags & CHUNK_FLAG_IS_DIRTY) != 0 {
            unsafe {
                *out_ptr.add(offset) = chunk_idx as u32;
            }
            offset += 1;
            if mark_undirty != 0 {
                state.chunks[chunk_idx].flags &= !CHUNK_FLAG_IS_DIRTY;
            }
        }
    }
    offset as u32
}

fn collect_render_dirty_chunks_in_viewport(min_x: i32, min_y: i32, max_x: i32, max_y: i32) {
    let state = get_state();
    let render_ptr = state.render_signals.as_mut_ptr();
    let chunks_ptr = state.chunks.as_mut_ptr();
    let chunks_len = state.chunks.len();
    let render_len = state.render_signals.len();

    for chunk_idx in 0..chunks_len {
        let chunk = unsafe { &mut *chunks_ptr.add(chunk_idx) };
        if chunk.x < min_x || chunk.x > max_x || chunk.y < min_y || chunk.y > max_y {
            continue;
        }

        let mut is_dirty = (chunk.flags & CHUNK_FLAG_IS_DIRTY) != 0;
        for &node_idx in &chunk.nodes {
            if node_idx == u32::MAX || node_idx as usize >= render_len {
                continue;
            }
            let current_signal = state.get_node_signal(node_idx);
            let last_render_signal = unsafe { *render_ptr.add(node_idx as usize) };
            if current_signal != last_render_signal {
                unsafe {
                    *render_ptr.add(node_idx as usize) = current_signal;
                }
                is_dirty = true;
            }
        }

        if is_dirty {
            chunk.flags |= CHUNK_FLAG_IS_DIRTY;
        }
    }
}

#[no_mangle]
pub extern "C" fn copy_dirty_chunks_in_viewport(
    out_ptr: *mut u32,
    mark_undirty: i32,
    min_x: i32,
    min_y: i32,
    max_x: i32,
    max_y: i32,
) -> u32 {
    collect_render_dirty_chunks_in_viewport(min_x, min_y, max_x, max_y);
    let state = get_state();
    let mut offset = 0;
    for chunk_idx in 0..state.chunks.len() {
        let chunk = &mut state.chunks[chunk_idx];
        if chunk.x >= min_x && chunk.x <= max_x && chunk.y >= min_y && chunk.y <= max_y {
            if (chunk.flags & CHUNK_FLAG_IS_DIRTY) != 0 {
                unsafe {
                    *out_ptr.add(offset) = chunk_idx as u32;
                }
                offset += 1;
                if mark_undirty != 0 {
                    chunk.flags &= !CHUNK_FLAG_IS_DIRTY;
                }
            }
        }
    }
    offset as u32
}

#[no_mangle]
pub extern "C" fn set_node_signal_export(node_idx: u32, signal: u8) {
    let state = get_state();

    let (
        is_in_cycle,
        head_type,
        cycle_idx,
        cycle_offset,
        is_in_path,
        path_idx,
        path_dist,
        chunk_idx,
    ) = {
        let node = &state.nodes[node_idx as usize];
        let cold = &state.cold_nodes[node_idx as usize];
        (
            cold.is_in_cycle,
            cold.head_type,
            cold.cycle_idx,
            cold.cycle_offset,
            cold.is_in_path,
            cold.path_idx,
            cold.path_distance,
            cold.chunk_idx,
        )
    };

    if is_in_cycle && head_type == CYCLE_HEAD_TYPE_NONE {
        let tick = state.tick;
        let Some(ref mut cycle_state) = state.cycles[cycle_idx as usize] else {
            return;
        };
        if signal == NODE_SIGNAL_NONE {
            cycle_state.clear_bit(tick, cycle_offset);
        } else {
            cycle_state.write_bit(tick, cycle_offset);
        }
    } else if is_in_path {
        let tick = state.tick;
        let p_idx = path_idx as usize;
        if p_idx < state.paths.len() {
            let path = &mut state.paths[p_idx];
            let targets_start = path.targets_start as usize;
            let targets_count = path.targets_count as usize;

            if signal == NODE_SIGNAL_ACTIVE {
                let start = tick.saturating_sub(path_dist as u64);
                let end = start + 1;
                path.push_pulse(start, end);

                for i in targets_start..(targets_start + targets_count) {
                    let pt = state.all_path_targets[i];
                    let target_node = pt.target_node;
                    let target_delay = pt.delay;

                    if target_delay >= path_dist {
                        let rem_delay = (target_delay - path_dist) as u64;
                        let on_tick = tick + rem_delay;
                        let off_tick = on_tick + 1;

                        state.time_wheel.schedule(target_node, 1, on_tick);
                        state.time_wheel.schedule(target_node, -1, off_tick);
                    }
                }
            } else {
                let input_tick = tick.saturating_sub(path_dist as u64);
                let was_removed = path.remove_pulse_at(input_tick);
                if was_removed {
                    for i in targets_start..(targets_start + targets_count) {
                        let pt = state.all_path_targets[i];
                        let target_node = pt.target_node;
                        let target_delay = pt.delay;

                        if target_delay >= path_dist {
                            let rem_delay = (target_delay - path_dist) as u64;
                            let on_tick = tick + rem_delay;
                            let off_tick = on_tick + 1;

                            state.time_wheel.cancel(target_node, true, on_tick);
                            state.time_wheel.cancel(target_node, false, off_tick);
                        }
                    }
                }
            }
        }
    } else {
        let n = &mut state.nodes[node_idx as usize];
        if n.signal != signal {
            n.signal = signal;
            n.flags |= FLAG_IS_UPDATED;
            state.mark_node_as_changed_non_temp(node_idx);
        }
    }

    state.make_dirty_chunk(chunk_idx);
}

#[no_mangle]
pub extern "C" fn on_path_build_export(
    path_idx: u32,
    source_idx: u32,
    max_delay: u32,
    targets_count: u32,
    internal_count: u32,
) {
    let mut targets = Vec::with_capacity(targets_count as usize);
    let mut internal = Vec::with_capacity(internal_count as usize);

    unsafe {
        let ptr = STAGING_BUFFER.as_ptr();
        let mut offset = 0;
        for _ in 0..targets_count {
            let node_idx = *ptr.add(offset);
            let delay = *ptr.add(offset + 1);
            targets.push(PathTarget {
                target_node: node_idx,
                delay,
            });
            offset += 2;
        }
        for _ in 0..internal_count {
            let node_idx = *ptr.add(offset);
            let dist = *ptr.add(offset + 1);
            internal.push(PathInternalNode {
                node_idx,
                dist,
            });
            offset += 2;
        }
    }

    get_state().on_path_build(path_idx, source_idx, max_delay, &targets, &internal);
}

#[no_mangle]
pub extern "C" fn on_path_dismantle_export(
    path_idx: u32,
    source_idx: u32,
    internal_count: u32,
    targets_count: u32,
    links_count: u32,
    detectors_count: u32,
) {
    let mut internal = Vec::with_capacity(internal_count as usize);
    let mut targets = Vec::with_capacity(targets_count as usize);
    let mut links = Vec::with_capacity(links_count as usize);
    let mut detectors = Vec::with_capacity(detectors_count as usize);

    unsafe {
        let ptr = STAGING_BUFFER.as_ptr();
        let mut offset = 0;
        for _ in 0..internal_count {
            internal.push(*ptr.add(offset));
            offset += 1;
        }
        for _ in 0..targets_count {
            targets.push(*ptr.add(offset));
            offset += 1;
        }
        for _ in 0..links_count {
            links.push(*ptr.add(offset));
            offset += 1;
        }
        for _ in 0..detectors_count {
            detectors.push(*ptr.add(offset));
            offset += 1;
        }
    }

    get_state().on_path_dismantle(
        path_idx,
        source_idx,
        &internal,
        &targets,
        &links,
        &detectors,
    );
}

#[no_mangle]
pub extern "C" fn on_cycle_build_export(
    cycle_idx: u32,
    cycle_length: u32,
    nodes_count: u32,
    heads_count: u32,
) {
    let mut cycle_nodes = Vec::new();
    let mut cycle_heads = Vec::new();

    unsafe {
        let ptr = STAGING_BUFFER.as_ptr();
        for i in 0..nodes_count {
            cycle_nodes.push(*ptr.add(i as usize));
        }
        for i in 0..heads_count {
            cycle_heads.push(*ptr.add((nodes_count + i) as usize));
        }
    }

    get_state().on_cycle_build(cycle_idx, cycle_length, &cycle_nodes, &cycle_heads);
}

#[no_mangle]
pub extern "C" fn on_cycle_dismantle_export(cycle_idx: u32, nodes_count: u32, heads_count: u32) {
    let mut cycle_nodes = Vec::new();
    let mut cycle_heads = Vec::new();

    unsafe {
        let ptr = STAGING_BUFFER.as_ptr();
        for i in 0..nodes_count {
            cycle_nodes.push(*ptr.add(i as usize));
        }
        for i in 0..heads_count {
            cycle_heads.push(*ptr.add((nodes_count + i) as usize));
        }
    }

    get_state().on_cycle_dismantle(cycle_idx, &cycle_nodes, &cycle_heads);
}

#[no_mangle]
pub extern "C" fn serialize_state_export() -> *const u8 {
    let state = get_state();
    let bytes = serialize_state(state);
    unsafe {
        SERIALIZED_BUFFER = bytes;
        SERIALIZED_BUFFER.as_ptr()
    }
}

#[no_mangle]
pub extern "C" fn get_serialized_length() -> u32 {
    unsafe { SERIALIZED_BUFFER.len() as u32 }
}

#[no_mangle]
pub extern "C" fn deserialize_state_export(len: u32) {
    let state = get_state();
    unsafe {
        let ptr = STAGING_BUFFER.as_ptr() as *const u8;
        let data = std::slice::from_raw_parts(ptr, len as usize);
        deserialize_state(state, data);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tick_past_u32_max() {
        let state = get_state();
        state.tick = 5_000_000_000u64; // > 2^32 (4_294_967_296)
        assert_eq!(get_tick(), 5_000_000_000.0);
    }

    #[test]
    fn test_cycle_past_u32_max() {
        let mut cycle = cycle::CycleState::new(0, 5);
        let tick = 10_000_000_000u64;
        cycle.write_bit(tick, 0);
        assert!(cycle.get_bit(tick, 0));
        assert!(!cycle.get_bit(tick + 1, 0));
        assert!(cycle.get_bit(tick + 5, 0));
    }

    #[test]
    fn test_path_past_u32_max() {
        let mut path = path::PathState::new(0, 0, 10, 0, 1);
        let tick = 10_000_000_000u64;
        path.push_pulse(tick, tick + 2);
        assert!(path.is_signal_active_at(tick + 1, 0));
        assert!(!path.is_signal_active_at(tick + 3, 0));
    }

    #[test]
    fn test_serialization_roundtrip_large_tick() {
        let state = get_state();
        state.tick = 8_000_000_000u64;
        let bytes = serialization::serialize_state(state);
        let mut restored = state::GraphState::new();
        serialization::deserialize_state(&mut restored, &bytes);
        assert_eq!(restored.tick, 8_000_000_000u64);
    }

    #[test]
    fn test_debug_active_nodes() {
        init();
        set_debug_active_nodes_enabled(true);
        assert!(is_debug_active_nodes_enabled());

        update_node_state(
            0, 0, NODE_TYPE_SOURCE, 1, 0, -1, 0, 0, 0, 0, 0, 0, -1, -1,
        );

        run_tick();

        let count = get_debug_active_nodes_count();
        assert!(count >= 1);

        let ptr = get_debug_active_nodes_stats_ptr();
        let stats_slice = unsafe { std::slice::from_raw_parts(ptr, 21) };
        assert_eq!(stats_slice[0], 1.0);
        assert!(stats_slice[1] >= 1.0);

        let state = get_state();
        state.has_paths = true;
        update_node_state(
            1, 0, NODE_TYPE_BUTTON, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, -1,
        );
        let state = get_state();
        state.time_wheel.schedule_active(1, true, state.tick);
        assert_eq!(state.time_wheel.total_scheduled(), 1);

        run_tick();
        let stats_slice = unsafe { std::slice::from_raw_parts(ptr, 21) };
        assert_eq!(stats_slice[0], 2.0);
        assert_eq!(stats_slice[19], 1.0);

        reset_debug_active_nodes_data();
        let reset_slice = unsafe { std::slice::from_raw_parts(ptr, 21) };
        assert_eq!(reset_slice[0], 0.0);
        assert_eq!(get_debug_active_nodes_count(), 1);

        reset_export();
        assert_eq!(get_debug_active_nodes_count(), 0);

        set_debug_active_nodes_enabled(false);
        assert!(!is_debug_active_nodes_enabled());
    }
}
