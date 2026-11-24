/** One choice in an options-array control (SimpleSelect, SegmentedControl). */
export interface ControlOption<T extends string, L = string> {
  label: L;
  value: T;
}
