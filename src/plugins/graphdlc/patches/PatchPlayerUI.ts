import type { Game } from '@logic-arrows/player/game';
import type { PlayerUI } from '@logic-arrows/player/player-ui';
import type { GraphDLC } from 'src/core/GraphDLC';
import type { ActiveNodesDebugData } from 'src/core/graph/engines/core/types/ActiveNodesDebug';
import type { PatchLoader } from 'src/core/PatchLoader';
import type { IPatcher } from '../../Patcher';
import {
    DebugMode,
    DebugModeSetting,
} from '../settings/tools/DebugModeSetting';

interface PrivatePlayerUI {
    fpsDisplay: HTMLDivElement | null;
    game: Game | null;
}

export const PatchPlayerUI: IPatcher = (
    patchLoader: PatchLoader,
    _graphDLC: GraphDLC,
) => {
    patchLoader.addDefinitionPatch('PlayerUI', (_module: typeof PlayerUI) => {
        return class PlayerUI extends _module {
            public startTickFrom: number = 0;
            private cachedDebugText: string = '';
            private lastDebugResetTime: number = 0;

            public addFpsDisplay(): void {
                const _this = this as any as PrivatePlayerUI;
                super.addFpsDisplay();
                _this.fpsDisplay?.addEventListener('click', () => {
                    const targetStartOffset =
                        _this.game?.gameMap.graph.engine.getTick() ?? 0;

                    if (this.startTickFrom === targetStartOffset) {
                        this.startTickFrom = 0;
                    } else {
                        this.startTickFrom = targetStartOffset;
                    }
                    this.updateFpsDisplay();
                });
            }

            private formatDebugData(data: ActiveNodesDebugData): string {
                const pct =
                    data.totalActiveNodes > 0
                        ? (
                              (data.totalChangedNodes / data.totalActiveNodes) *
                              100
                          ).toFixed(1)
                        : '0';

                return [
                    `Active: ~${data.avgActiveNodes.toFixed(1)}/t (last: ${data.lastTickActiveNodes}, max: ${data.maxActiveNodes})`,
                    `Changed: ~${data.avgChangedNodes.toFixed(1)} (${pct}%) | Skipped: ~${data.avgSkippedNodes.toFixed(1)}`,
                    `Cycles: R: ${data.totalReadHeads} | W: ${data.totalWriteHeads} | C: ${data.totalClearHeads} | XOR: ${data.totalXorWriteHeads}`,
                    `TimeWheel: ~${data.avgTimeWheelEvents.toFixed(1)}/t | Sched: ${data.timeWheelEventsScheduled}`,
                ].join('\n');
            }

            public updateFpsDisplay(): void {
                const _this = this as any as PrivatePlayerUI;
                if (_this.fpsDisplay === null || _this.game === null) return;

                const fps = _this.game.getFPS();
                const tps = _this.game.getTPS();
                const tick = _this.game.gameMap.graph.engine.getTick();
                const tickCounter = tick - this.startTickFrom;
                const [mouseX, mouseY] = _this.game.mousePosition;

                const tickText =
                    tickCounter < 0 || this.startTickFrom === 0
                        ? `Tick: ${tick.toLocaleString('ru-RU')}`
                        : `Tick: +${tickCounter.toLocaleString('ru-RU')}`;

                let debugText = '';
                if (DebugModeSetting.value === DebugMode.SHOW_CHANGES) {
                    const engine = _this.game.gameMap.graph.engine;
                    if (!engine.capabilities.supportDebugNodes) {
                        debugText = '\n\nDEBUG MODE:\nEngine unsupported';
                    } else {
                        const now = performance.now();
                        const isPlaying = _this.game.playing;

                        if (this.lastDebugResetTime === 0) {
                            this.lastDebugResetTime = now;
                        }

                        if (isPlaying) {
                            if (now - this.lastDebugResetTime >= 1000) {
                                const data = engine.getDebugData();
                                if (data && data.ticksCount > 0) {
                                    this.cachedDebugText =
                                        this.formatDebugData(data);
                                    engine.resetDebugData();
                                }
                                this.lastDebugResetTime = now;
                            } else if (this.cachedDebugText === '') {
                                const data = engine.getDebugData();
                                if (data && data.ticksCount > 0) {
                                    this.cachedDebugText =
                                        this.formatDebugData(data);
                                }
                            }
                        } else {
                            const data = engine.getDebugData();
                            if (data && data.ticksCount > 0) {
                                this.cachedDebugText =
                                    this.formatDebugData(data);
                                engine.resetDebugData();
                                this.lastDebugResetTime = now;
                            }
                        }

                        debugText = this.cachedDebugText
                            ? `\n\nDEBUG MODE:\n${this.cachedDebugText}`
                            : '\n\nDEBUG MODE:\nWaiting for ticks...';
                    }
                } else {
                    this.cachedDebugText = '';
                    this.lastDebugResetTime = 0;
                }

                _this.fpsDisplay.innerText = `FPS: ${fps}\nTPS: ${tps.toLocaleString('ru-RU')}\n${tickText}\nPosition: [${mouseX}, ${mouseY}]${debugText}`;
            }
        };
    });
};
