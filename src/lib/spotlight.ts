export interface SpotlightArea {
  /** Left edge, percent of image width. */
  x: number;
  /** Top edge, percent of image height. */
  y: number;
  /** Width, percent of image width. */
  w: number;
  /** Height, percent of image height. */
  h: number;
  /** Optional floating label for the spotlight. */
  label?: string;
}
