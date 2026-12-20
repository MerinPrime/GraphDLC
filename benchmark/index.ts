import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { GameMap } from '@logic-arrows/game-logic/game-map';
import { load } from '@logic-arrows/utils/load';
import { Graph } from 'src/core/graph/ast/Graph';
import { NodeSignal } from 'src/core/graph/engines/core/NodeSignal';
import type { IEngine } from 'src/core/graph/engines/core/types/IEngine';
import { instantiateRustEngine } from 'src/core/graph/engines/native_exp/loader';
import { NativeExpEngine } from 'src/core/graph/engines/native_exp/NativeExpEngine';
import { RawEngine } from 'src/core/graph/engines/raw/RawEngine';
import {
    GraphEngine,
    GraphEngineSetting,
} from 'src/plugins/graphdlc/settings/performance/GraphEngineSetting';
import { StaticSeedSetting } from 'src/plugins/graphdlc/settings/tools/StaticSeedSetting';

export const MAP_DATA = 'benchmark/computer.txt';
export const FIXED_SEED = 1337;
export const FIRST_ACTIVATE_COORDS: readonly [number, number] = [576, 572];
export const WAIT_AFTER_FIRST_TICKS = 100_000;
export const SECOND_ACTIVATE_COORDS: readonly [number, number] = [485, 580];
export const PRE_RUN_TICKS = 1_000_000;
export const TICKS_PER_SAMPLE = 1_000_000;
export const SAMPLES = 5;

function parseMapBuffer(input: string | number[]): number[] {
    if (Array.isArray(input)) return input;
    const trimmed = input.trim();
    if (!trimmed) {
        throw new Error('Map data is empty');
    }
    if (fs.existsSync(trimmed)) {
        return parseMapBuffer(fs.readFileSync(trimmed, 'utf8'));
    }
    try {
        const binaryString = atob(trimmed);
        const buffer = new Array<number>(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
            buffer[i] = binaryString.charCodeAt(i);
        }
        return buffer;
    } catch {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
    }
    throw new Error('Unsupported map format');
}

type EngineKind = 'native_exp' | 'raw';

function loadMapIntoGraph(
    mapBuffer: number[],
    enablePaths: boolean,
    kind: EngineKind = 'native_exp',
): { map: GameMap; graph: Graph; engine: IEngine } {
    GraphEngineSetting.value =
        kind === 'raw'
            ? GraphEngine.STANDARD
            : enablePaths
              ? GraphEngine.NATIVE_EXP_WITH_PATHES
              : GraphEngine.NATIVE_EXP;
    StaticSeedSetting.value = FIXED_SEED;

    const map = new GameMap();
    const graph = new Graph(map);
    load(map, mapBuffer);

    const engine: IEngine =
        kind === 'raw' ? new RawEngine() : new NativeExpEngine(enablePaths);
    graph.engine = engine;

    graph.updater.beginLoading();
    map.chunks.forEach((chunk) => {
        for (let i = 0; i < 256; i++) {
            const arrow = chunk.getArrowByIndex(i);
            if (arrow.type !== 0) {
                const globalX = chunk.x * 16 + (i & 15);
                const globalY = chunk.y * 16 + (i >> 4);
                graph.updateArrowState(arrow, chunk, globalX, globalY);
            }
        }
    });
    graph.updater.endLoading();

    const startOpt = performance.now();
    graph.flushCycles();
    const optMs = performance.now() - startOpt;

    const cycleCount = graph.getCycles().filter((c) => c !== null).length;
    const pathCount = graph.getPaths().length;
    console.log(
        `[Benchmark] Optimized in ${optMs.toFixed(1)}ms | Nodes: ${graph.getNodes().length} | Cycles: ${cycleCount} | Paths: ${pathCount}`,
    );

    return { map, graph, engine };
}

function activateCoord(
    graph: Graph,
    engine: IEngine,
    coords: readonly [number, number],
): number {
    const [x, y] = coords;
    const node = graph.getOrCreateNodeByCoords(x, y);
    if (node.arrowType === 0) {
        console.warn(
            `[Benchmark] Warning: cell at [${x}, ${y}] is EMPTY (nodeIdx=${node.nodeIdx})`,
        );
    }
    engine.setNodeSignal(node.nodeIdx, NodeSignal.ACTIVE);
    return node.nodeIdx;
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms: number): void {
    Atomics.wait(sleepBuffer, 0, 0, ms);
}

function runTarget(
    mapBuffer: number[],
    enablePaths: boolean,
    kind: EngineKind = 'native_exp',
    ticksPerSample: number = TICKS_PER_SAMPLE,
    preRunTicks: number = PRE_RUN_TICKS,
): {
    name: string;
    nodes: number;
    meanTps: number;
    stdTps: number;
    stdPercent: number;
    minTps: number;
    maxTps: number;
    tpsList: number[];
} {
    const name =
        kind === 'raw'
            ? 'Raw'
            : enablePaths
              ? 'NativeExp (With Paths)'
              : 'NativeExp (No Paths)';
    const { graph, engine } = loadMapIntoGraph(mapBuffer, enablePaths, kind);

    StaticSeedSetting.value = FIXED_SEED;
    engine.reset();

    const firstIdx = activateCoord(graph, engine, FIRST_ACTIVATE_COORDS);
    console.log(
        `[Benchmark] ${name}: seed=${FIXED_SEED}, activated [${FIRST_ACTIVATE_COORDS[0]}, ${FIRST_ACTIVATE_COORDS[1]}] (nodeIdx=${firstIdx}), running ${WAIT_AFTER_FIRST_TICKS.toLocaleString()} ticks...`,
    );
    const waitStart = performance.now();
    engine.runManyTicks(WAIT_AFTER_FIRST_TICKS);
    console.log(
        `[Benchmark] ${name}: 100k wait done in ${(performance.now() - waitStart).toFixed(1)}ms (tick=${engine.getTick()})`,
    );

    const secondIdx = activateCoord(graph, engine, SECOND_ACTIVATE_COORDS);
    console.log(
        `[Benchmark] ${name}: activated [${SECOND_ACTIVATE_COORDS[0]}, ${SECOND_ACTIVATE_COORDS[1]}] (nodeIdx=${secondIdx}), running ${preRunTicks.toLocaleString()} pre-run ticks...`,
    );
    const preStart = performance.now();
    engine.runManyTicks(preRunTicks);
    const preSec = (performance.now() - preStart) / 1000;
    console.log(
        `[Benchmark] ${name}: pre-run done in ${(preSec * 1000).toFixed(1)}ms (~${Math.round(preRunTicks / preSec).toLocaleString()} TPS, tick=${engine.getTick()}, isChanged=${engine.isChanged()})`,
    );

    if (process.argv.includes('--diag')) {
        engine.setDebugNodesState(true);
        engine.resetDebugData();
        engine.runManyTicks(1000);
        const dbg = engine.getDebugData();
        const active = engine.getActiveNodeIndices();
        const nodes = graph.getNodes();
        const byType: Record<number, number> = {};
        const byLinks: Record<number, number> = {};
        for (let i = 0; i < active.length; i++) {
            const n = nodes[active[i]];
            if (!n) continue;
            byType[n.type] = (byType[n.type] || 0) + 1;
            byLinks[n.links.length] = (byLinks[n.links.length] || 0) + 1;
        }
        const sampleActive = Array.from(active.slice(0, 15)).map((idx) => {
            const n = nodes[idx];
            return n
                ? {
                      idx,
                      t: n.type,
                      pos: [n.globalX, n.globalY],
                      in: n.backLinks.map((b) => `${b.nodeIdx}(t${b.type})`),
                      out: n.links.map((l) => `${l.nodeIdx}(t${l.type})`),
                  }
                : idx;
        });
        engine.setDebugNodesState(false);
        console.log('[Diag 1000 ticks avg]', {
            avgActiveNodes: Number(dbg.avgActiveNodes.toFixed(1)),
            avgChangedNodes: Number(dbg.avgChangedNodes.toFixed(1)),
            avgSkippedNodes: Number(dbg.avgSkippedNodes.toFixed(1)),
            avgReadHeads: Number(dbg.avgReadHeads.toFixed(1)),
            avgWriteHeads: Number(dbg.avgWriteHeads.toFixed(1)),
            avgClearHeads: Number(dbg.avgClearHeads.toFixed(1)),
            avgXorWriteHeads: Number(dbg.avgXorWriteHeads.toFixed(1)),
            avgTimeWheelEvents: Number(dbg.avgTimeWheelEvents.toFixed(1)),
            timeWheelEventsScheduled: dbg.timeWheelEventsScheduled,
            lastTickByType: byType,
            lastTickByLinksCount: byLinks,
            sampleActive,
        });
    }

    const globalWithGc = globalThis as { gc?: () => void };
    if (typeof globalWithGc.gc === 'function') {
        globalWithGc.gc();
    }

    const tpsList: number[] = [];
    for (let sample = 0; sample < SAMPLES; sample++) {
        sleepSync(50);
        const start = performance.now();
        engine.runManyTicks(ticksPerSample);
        const elapsedSec = (performance.now() - start) / 1000;
        const tps = ticksPerSample / elapsedSec;
        tpsList.push(tps);
        console.log(
            `[Benchmark] ${name} sample ${sample + 1}/${SAMPLES}: ${Math.round(tps).toLocaleString()} TPS (${(elapsedSec * 1000).toFixed(1)}ms, tick=${engine.getTick()})`,
        );
    }

    const meanTps = tpsList.reduce((acc, v) => acc + v, 0) / tpsList.length;
    const variance =
        tpsList.reduce((acc, v) => acc + (v - meanTps) ** 2, 0) /
        (tpsList.length - 1 || 1);
    const stdTps = Math.sqrt(variance);
    const stdPercent = (stdTps / meanTps) * 100;
    const minTps = Math.min(...tpsList);
    const maxTps = Math.max(...tpsList);

    return {
        name,
        nodes: graph.getNodes().length,
        meanTps,
        stdTps,
        stdPercent,
        minTps,
        maxTps,
        tpsList,
    };
}

function verifyCorrectness(mapBuffer: number[]): void {
    const withPaths = loadMapIntoGraph(mapBuffer, true);
    const noPaths = loadMapIntoGraph(mapBuffer, false);

    for (const { engine } of [withPaths, noPaths]) {
        StaticSeedSetting.value = FIXED_SEED;
        engine.reset();
    }

    activateCoord(withPaths.graph, withPaths.engine, FIRST_ACTIVATE_COORDS);
    activateCoord(noPaths.graph, noPaths.engine, FIRST_ACTIVATE_COORDS);
    withPaths.engine.runManyTicks(WAIT_AFTER_FIRST_TICKS);
    noPaths.engine.runManyTicks(WAIT_AFTER_FIRST_TICKS);

    activateCoord(withPaths.graph, withPaths.engine, SECOND_ACTIVATE_COORDS);
    activateCoord(noPaths.graph, noPaths.engine, SECOND_ACTIVATE_COORDS);
    withPaths.engine.runManyTicks(200_000);
    noPaths.engine.runManyTicks(200_000);

    const nodeCount = noPaths.graph.getNodes().length;
    let diffs = 0;
    const sampleDiffs: Array<{ idx: number; withPaths: number; noPaths: number }> = [];
    for (let i = 0; i < nodeCount; i++) {
        const s1 = withPaths.engine.getNodeSignal(i);
        const s2 = noPaths.engine.getNodeSignal(i);
        if (s1 !== s2) {
            diffs++;
            if (sampleDiffs.length < 10) {
                sampleDiffs.push({ idx: i, withPaths: s1, noPaths: s2 });
            }
        }
    }
    console.log(`[Verify] Checked ${nodeCount} nodes at tick=${withPaths.engine.getTick()}: diffs=${diffs}`);
    if (diffs > 0) {
        console.error('[Verify] Sample diffs:', sampleDiffs);
        process.exitCode = 1;
    }
}

export function runBenchmark(): void {
    instantiateRustEngine();
    const mapBuffer = parseMapBuffer(MAP_DATA);
    if (process.argv.includes('--verify')) {
        verifyCorrectness(mapBuffer);
        return;
    }
    const compare = process.argv.includes('--compare');
    const rawOnly = process.argv.includes('--raw');

    const results = rawOnly
        ? [runTarget(mapBuffer, false, 'raw', 50_000, 100_000)]
        : [runTarget(mapBuffer, true, 'native_exp')];
    if (compare) {
        if (!rawOnly) {
            results.push(runTarget(mapBuffer, false, 'native_exp'));
            results.push(runTarget(mapBuffer, false, 'raw', 50_000, 100_000));
        }
    }

    const usedTicks = rawOnly ? 50_000 : TICKS_PER_SAMPLE;
    console.log(
        `\nSeed: ${FIXED_SEED} | Samples: ${SAMPLES} × ${usedTicks.toLocaleString()} ticks (raw uses 50,000 ticks/sample after 100,000 pre-run)\n`,
    );
    console.table(
        results.map((r) => ({
            Engine: r.name,
            Nodes: r.nodes,
            'Mean TPS': Math.round(r.meanTps).toLocaleString(),
            'Min TPS': Math.round(r.minTps).toLocaleString(),
            'Max TPS': Math.round(r.maxTps).toLocaleString(),
            'Std (TPS)': `±${Math.round(r.stdTps).toLocaleString()}`,
            'Std%': `±${r.stdPercent.toFixed(2)}%`,
        })),
    );
}

runBenchmark();
