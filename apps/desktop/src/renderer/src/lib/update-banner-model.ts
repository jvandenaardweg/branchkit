/**
 * The update banner's view-model. The mapping itself now lives in the cross-process
 * `@shared/update-presentation` so the banner and the main-process tray render the SAME
 * wording/tone/actions and can't drift — this module is just the renderer's import point.
 */
export { type UpdatePresentation as UpdateBannerModel, updatePresentation as updateBannerModel } from "@shared/update-presentation";
