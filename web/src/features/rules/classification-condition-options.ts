export const CONDITION_LABELS: Readonly<Record<string, string>> = {
  mediaType: "媒体类型",
  mediaTypes: "媒体类型",
  genres: "题材",
  countries: "国家/地区",
  languages: "语言",
  yearMin: "年份下限",
  yearMax: "年份上限",
  canonicalYear: "精确年份",
  keywords: "关键词",
};

export interface ChipOption {
  readonly value: string;
  readonly label: string;
}

export const MEDIA_TYPE_OPTIONS: readonly ChipOption[] = [
  { value: "movie", label: "电影" },
  { value: "tv", label: "剧集" },
];

export const GENRE_OPTIONS: readonly ChipOption[] = [
  { value: "Action", label: "动作" },
  { value: "Comedy", label: "喜剧" },
  { value: "Drama", label: "剧情" },
  { value: "Documentary", label: "纪录片" },
  { value: "Animation", label: "动画" },
  { value: "Science Fiction", label: "科幻" },
  { value: "Sci-Fi & Fantasy", label: "科幻与奇幻" },
  { value: "Crime", label: "犯罪" },
  { value: "Romance", label: "爱情" },
  { value: "Thriller", label: "惊悚" },
  { value: "Family", label: "家庭" },
];

export const COUNTRY_OPTIONS: readonly ChipOption[] = [
  { value: "CN", label: "中国大陆" },
  { value: "HK", label: "中国香港" },
  { value: "TW", label: "中国台湾" },
  { value: "US", label: "美国" },
  { value: "GB", label: "英国" },
  { value: "JP", label: "日本" },
  { value: "KR", label: "韩国" },
  { value: "FR", label: "法国" },
];

export const LANGUAGE_OPTIONS: readonly ChipOption[] = [
  { value: "zh", label: "中文" },
  { value: "en", label: "英语" },
  { value: "ja", label: "日语" },
  { value: "ko", label: "韩语" },
  { value: "yue", label: "粤语" },
  { value: "fr", label: "法语" },
];
