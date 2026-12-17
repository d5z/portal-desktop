import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer';
const stage = document.getElementById('stage')!,
  thumbs = document.getElementById('thumbs')!,
  status = document.getElementById('status')!;
const previous = document.getElementById('previous') as HTMLButtonElement,
  next = document.getElementById('next') as HTMLButtonElement;
let viewer: PptxViewer | undefined,
  index = 0;
let handles: { dispose(): void }[] = [];
let cover = false;
function fit() {
  if (cover) {
    stage.style.width = '100%';
    return;
  }
  const data = viewer?.presentationData;
  if (data)
    stage.style.width = `${Math.max(1, Math.min(stage.parentElement!.clientWidth - 64, ((stage.parentElement!.clientHeight - 64) * data.width) / data.height))}px`;
}
new ResizeObserver(fit).observe(stage.parentElement!);
async function show(value: number) {
  if (!viewer) return;
  index = Math.max(0, Math.min(value, viewer.slideCount - 1));
  await viewer.renderSlide(index);
  status.textContent = `${index + 1} / ${viewer.slideCount}`;
  previous.disabled = index === 0;
  next.disabled = index === viewer.slideCount - 1;
  thumbs
    .querySelectorAll('button')
    .forEach((button, i) => button.setAttribute('aria-current', String(i === index)));
}
previous.onclick = () => void show(index - 1);
next.onclick = () => void show(index + 1);
document.addEventListener('keydown', (event) => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  )
    return;
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  event.preventDefault();
  void show(index + (event.key === 'ArrowRight' ? 1 : -1));
});
document.addEventListener(
  'click',
  (e) => {
    if ((e.target as Element).closest('a')) e.preventDefault();
  },
  true,
);
window.addEventListener('message', async (e) => {
  if (
    e.source !== parent ||
    e.data?.type !== 'pptx:open' ||
    !(e.data.blob instanceof Blob) ||
    e.data.blob.size > 128 * 1024 * 1024
  )
    return;
  const reply = e.ports[0];
  cover = !!reply;
  document.body.classList.toggle('cover', cover);
  const { labels, lang } = e.data;
  document.documentElement.lang = lang;
  previous.ariaLabel = labels.previous;
  next.ariaLabel = labels.next;
  thumbs.ariaLabel = labels.thumbs;
  try {
    handles.forEach((h) => h.dispose());
    handles = [];
    viewer?.destroy();
    thumbs.replaceChildren();
    status.textContent = labels.loading;
    viewer = new PptxViewer(stage, {
      zipLimits: RECOMMENDED_ZIP_LIMITS,
      lazySlides: true,
      lazyMedia: true,
      pdfjs: false,
    });
    await viewer.open(e.data.blob, { renderMode: 'slide' });
    fit();
    await show(0);
    if (reply) {
      reply.postMessage(viewer.slideCount);
      reply.close();
      return;
    }
    // Thumbnails mount on demand so large decks do not render every slide eagerly.
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const button = entry.target as HTMLButtonElement;
            const h = viewer?.renderThumbnailToContainer(Number(button.dataset.index), button, {
              width: 100,
            });
            if (h) handles.push(h);
            observer.unobserve(button);
          }
        }),
      { root: thumbs },
    );
    handles.push({ dispose: () => observer.disconnect() });
    for (let i = 0; i < viewer.slideCount; i++) {
      const button = document.createElement('button');
      button.dataset.index = String(i);
      button.setAttribute('aria-label', labels.slide.replace('{number}', String(i + 1)));
      button.setAttribute('aria-current', String(i === 0));
      button.onclick = () => void show(i);
      thumbs.append(button);
      observer.observe(button);
    }
  } catch {
    reply?.postMessage(0);
    status.textContent = labels.failed;
  }
});
