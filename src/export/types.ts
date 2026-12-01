export interface PicturePage {
  data: string;
  width: number;
  height: number;
  notes?: string[];
}

export type DocumentFormat = 'pdf' | 'pptx';
