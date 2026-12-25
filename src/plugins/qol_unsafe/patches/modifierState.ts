export const modifierState = {
    ctrl: false,
    alt: false,
    shift: false,
};

export function syncModifierState(e: KeyboardEvent | MouseEvent): void {
    modifierState.ctrl = e.ctrlKey || e.metaKey;
    modifierState.alt = e.altKey;
    modifierState.shift = e.shiftKey;
}

export function resetModifierState(): void {
    modifierState.ctrl = false;
    modifierState.alt = false;
    modifierState.shift = false;
}
