export const enum ActiveNodeDebugFlags {
    NONE = 0,
    CHANGED = 1 << 0,
    SKIPPED = 1 << 1,
    SIGNAL_ACTIVE = 1 << 2,
    SIGNAL_PENDING = 1 << 3,
    CYCLE_READ = 1 << 4,
    CYCLE_WRITE = 1 << 5,
    CYCLE_CLEAR = 1 << 6,
    CYCLE_XOR = 1 << 7,
}

export interface ActiveNodesDebugData {
    ticksCount: number;

    totalActiveNodes: number;
    avgActiveNodes: number;
    lastTickActiveNodes: number;
    maxActiveNodes: number;

    totalChangedNodes: number;
    avgChangedNodes: number;
    lastTickChangedNodes: number;
    maxChangedNodes: number;

    totalSkippedNodes: number;
    avgSkippedNodes: number;
    lastTickSkippedNodes: number;

    totalReadHeads: number;
    avgReadHeads: number;
    lastTickReadHeads: number;

    totalWriteHeads: number;
    avgWriteHeads: number;
    lastTickWriteHeads: number;

    totalClearHeads: number;
    avgClearHeads: number;
    lastTickClearHeads: number;

    totalXorWriteHeads: number;
    avgXorWriteHeads: number;
    lastTickXorWriteHeads: number;

    timeWheelEventsScheduled: number;
    totalTimeWheelEvents: number;
    avgTimeWheelEvents: number;
    lastTickTimeWheelEvents: number;
    maxTimeWheelEvents: number;
}

export class ActiveNodesDebugStorage {
    public ticksCount = 0;

    public totalActiveNodes = 0;
    public lastTickActiveNodes = 0;
    public maxActiveNodes = 0;

    public totalChangedNodes = 0;
    public lastTickChangedNodes = 0;
    public maxChangedNodes = 0;

    public totalSkippedNodes = 0;
    public lastTickSkippedNodes = 0;

    public totalReadHeads = 0;
    public lastTickReadHeads = 0;

    public totalWriteHeads = 0;
    public lastTickWriteHeads = 0;

    public totalClearHeads = 0;
    public lastTickClearHeads = 0;

    public totalXorWriteHeads = 0;
    public lastTickXorWriteHeads = 0;

    public timeWheelEventsScheduled = 0;
    public totalTimeWheelEvents = 0;
    public lastTickTimeWheelEvents = 0;
    public maxTimeWheelEvents = 0;

    public reset(): void {
        this.ticksCount = 0;
        this.totalActiveNodes = 0;
        this.lastTickActiveNodes = 0;
        this.maxActiveNodes = 0;
        this.totalChangedNodes = 0;
        this.lastTickChangedNodes = 0;
        this.maxChangedNodes = 0;
        this.totalSkippedNodes = 0;
        this.lastTickSkippedNodes = 0;
        this.totalReadHeads = 0;
        this.lastTickReadHeads = 0;
        this.totalWriteHeads = 0;
        this.lastTickWriteHeads = 0;
        this.totalClearHeads = 0;
        this.lastTickClearHeads = 0;
        this.totalXorWriteHeads = 0;
        this.lastTickXorWriteHeads = 0;
        this.timeWheelEventsScheduled = 0;
        this.totalTimeWheelEvents = 0;
        this.lastTickTimeWheelEvents = 0;
        this.maxTimeWheelEvents = 0;
    }

    public getSnapshot(): ActiveNodesDebugData {
        const count = this.ticksCount;
        const avg = (total: number) => (count > 0 ? total / count : 0);
        return {
            ticksCount: count,
            totalActiveNodes: this.totalActiveNodes,
            avgActiveNodes: avg(this.totalActiveNodes),
            lastTickActiveNodes: this.lastTickActiveNodes,
            maxActiveNodes: this.maxActiveNodes,

            totalChangedNodes: this.totalChangedNodes,
            avgChangedNodes: avg(this.totalChangedNodes),
            lastTickChangedNodes: this.lastTickChangedNodes,
            maxChangedNodes: this.maxChangedNodes,

            totalSkippedNodes: this.totalSkippedNodes,
            avgSkippedNodes: avg(this.totalSkippedNodes),
            lastTickSkippedNodes: this.lastTickSkippedNodes,

            totalReadHeads: this.totalReadHeads,
            avgReadHeads: avg(this.totalReadHeads),
            lastTickReadHeads: this.lastTickReadHeads,

            totalWriteHeads: this.totalWriteHeads,
            avgWriteHeads: avg(this.totalWriteHeads),
            lastTickWriteHeads: this.lastTickWriteHeads,

            totalClearHeads: this.totalClearHeads,
            avgClearHeads: avg(this.totalClearHeads),
            lastTickClearHeads: this.lastTickClearHeads,

            totalXorWriteHeads: this.totalXorWriteHeads,
            avgXorWriteHeads: avg(this.totalXorWriteHeads),
            lastTickXorWriteHeads: this.lastTickXorWriteHeads,

            timeWheelEventsScheduled: this.timeWheelEventsScheduled,
            totalTimeWheelEvents: this.totalTimeWheelEvents,
            avgTimeWheelEvents: avg(this.totalTimeWheelEvents),
            lastTickTimeWheelEvents: this.lastTickTimeWheelEvents,
            maxTimeWheelEvents: this.maxTimeWheelEvents,
        };
    }
}
