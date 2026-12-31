declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.jpg' {
  const src: string;
  export default src;
}

declare module '*.svg' {
  const src: string;
  export default src;
}

declare module '*.css';

// CHANGELOG.md, bundled by the base webpack config as `asset/source`
// (About › "What's new in this version").
declare module '*.md' {
  const content: string;
  export default content;
}
