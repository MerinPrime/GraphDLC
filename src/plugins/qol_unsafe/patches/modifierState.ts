export const modifierState = {
    ctrl: false,
    alt: false,
};

export function syncModifierState(e: KeyboardEvent | MouseEvent): void {
    modifierState.ctrl = e.ctrlKey || e.metaKey;
    modifierState.alt = e.altKey;
}

export function resetModifierState(): void {
    modifierState.ctrl = false;
    modifierState.alt = false;
}
