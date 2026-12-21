declare module '*.png' {
  const imageUrl: string;
  export default imageUrl;
}

declare module '*.mp4' {
  const src: string;
  export default src;
}

declare module '*.css' {
  const content: { [className: string]: string };
  export default content;
}
