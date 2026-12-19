export namespace SaveTitleHook {
    let isHooked: boolean = false;
    let originalTitle: string | null = null;
    let _isMapChanged: boolean = false;
    let state: boolean = false;
    let revision: number = 0;

    export function isMapChanged(): boolean {
        return _isMapChanged;
    }

    export function getRevision(): number {
        return revision;
    }

    export function markSaved(savedRevision: number): void {
        if (revision === savedRevision) {
            setIsMapChanged(false);
        }
    }

    export function setIsMapChanged(newState: boolean): void {
        if (newState) {
            revision++;
        }
        if (_isMapChanged === newState) return;
        _isMapChanged = newState;
        if (isHooked && originalTitle) {
            document.title = originalTitle;
        }
    }

    export function tryHook(): void {
        if (isHooked) return;
        const descriptor = Object.getOwnPropertyDescriptor(
            Document.prototype,
            'title',
        );
        if (descriptor) {
            Object.defineProperty(document, 'title', {
                get() {
                    return descriptor.get?.call(this) ?? '';
                },
                set(val) {
                    originalTitle = val;
                    if (state && _isMapChanged) val = `* ${val}`;
                    descriptor.set?.call(this, val);
                },
                configurable: true,
                enumerable: true,
            });
            isHooked = true;
        }
    }

    export function tryUnhook() {
        if (isHooked) {
            delete (document as any).title;
            originalTitle = null;
        }
    }

    export function setHookState(newState: boolean) {
        state = newState;
        if (originalTitle) document.title = originalTitle;
    }
}
