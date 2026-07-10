/**
 * Platform flag for renderer chrome decisions (frameless title bar, traffic-light
 * clearance). Resolved once — the platform can't change within a session.
 */
export const isMac = window.api.platform === "darwin";
