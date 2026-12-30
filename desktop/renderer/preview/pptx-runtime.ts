import {
  buildPresentation,
  parseZipLazyMedia,
  PptxViewer,
  RECOMMENDED_ZIP_LIMITS,
} from '@aiden0z/pptx-renderer';
const stage = document.getElementById('stage')!,
  notice = document.getElementById('notice')!,
  thumbs = document.getElementById('thumbs')!,
  status = document.getElementById('status')!;
const previous = document.getElementById('previous') as HTMLButtonElement,
  next = document.getElementById('next') as HTMLButtonElement;
let viewer: PptxViewer | undefined;
const handles: { dispose(): void }[] = [];
let cover = false;

// Lazy slides have no `hidden` value until rendered. Parse just the opening tag,
// skipping XML declarations and comments, without building a DOM for the shapes.
function isHidden(xml: string) {
  const tags = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|(<(?:[^<>"']|"[^"]*"|'[^']*')+)>/g;
  for (const [, tag] of xml.matchAll(tags)) {
    if (!tag) continue;
    const root = new DOMParser().parseFromString(
      tag.replace(/\/$/, '') + '/>',
      'application/xml',
    ).documentElement;
    if (root.localName !== 'sld') break;
    return /^(0|false|off|f)$/i.test(root.getAttribute('show')?.trim() ?? '');
  }
  throw new Error('Invalid slide XML');
}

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
document.addEventListener('keydown', (event) => {
  if (
    cover ||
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
  (event.key === 'ArrowRight' ? next : previous).click();
});
document.addEventListener(
  'click',
  (e) => {
    if ((e.target as Element).closest('a')) e.preventDefault();
  },
  true,
);
window.addEventListener('message', async (e) => {
  if (e.source !== parent || e.data?.type !== 'pptx:open' || !(e.data.blob instanceof Blob)) return;
  const reply = e.ports[0];
  cover = !!reply;
  document.body.className = cover ? 'cover' : '';
  const { labels, lang } = e.data;
  document.documentElement.lang = lang;
  previous.ariaLabel = labels.previous;
  next.ariaLabel = labels.next;
  thumbs.ariaLabel = labels.thumbs;
  handles.forEach((h) => h.dispose());
  handles.length = 0;
  viewer?.destroy();
  thumbs.replaceChildren();
  previous.disabled = next.disabled = true;
  previous.onclick = next.onclick = null;
  notice.hidden = true;
  notice.textContent = labels.hidden;
  stage.removeAttribute('aria-label');
  status.textContent = labels.loading;
  const current = new PptxViewer(stage, { pdfjs: false });
  viewer = current;
  try {
    // open() renders slide zero unconditionally, including in cover mode.
    const files = await parseZipLazyMedia(await e.data.blob.arrayBuffer(), RECOMMENDED_ZIP_LIMITS);
    if (viewer !== current) return;
    const data = buildPresentation(files, { lazySlides: true });
    const hidden = data.slides.map(({ slidePath }) => isHidden(files.slides.get(slidePath)!));
    const first = hidden.indexOf(false);

    async function show(index: number) {
      // Loading also starts resize-driven rendering. Leave an all-hidden
      // presentation unloaded until a specific slide has been requested.
      if (!current.presentationData) {
        document.body.classList.remove('all-hidden');
        current.load(data);
        fit();
      }
      await current.renderSlide(index);
      if (viewer !== current || cover || current.currentSlideIndex !== index) return;
      const number = String(index + 1);
      const suffix = hidden[index] ? ' · ' + labels.hidden : '';
      stage.ariaLabel = labels.slide.replace('{number}', number) + suffix;
      notice.hidden = !hidden[index];
      const before = index > 0 ? hidden.lastIndexOf(false, index - 1) : -1;
      const after = hidden.indexOf(false, index + 1);
      let position = `${number} / ${hidden.length}${suffix}`;
      if (hidden[index + 1]) {
        const hint =
          after < 0
            ? labels.remainingHidden
            : labels.skipHidden.replace('{number}', String(after + 1));
        position += ' · ' + hint;
      }
      status.textContent = position;
      previous.disabled = before < 0;
      next.disabled = after < 0;
      previous.onclick = () => void show(before);
      next.onclick = () => void show(after);
      thumbs
        .querySelectorAll('button')
        .forEach((button, i) => button.setAttribute('aria-current', String(i === index)));
    }
    // The viewer also follows in-slide links. Only the explicit hidden-slide
    // button may reveal a hidden target.
    current.goToSlide = async (index) => {
      if (!cover && hidden[index] === false) await show(index);
    };
    if (first >= 0) {
      await show(first);
      if (viewer !== current) return;
    } else {
      document.body.classList.add('all-hidden');
      status.textContent = labels.allHidden;
    }
    if (reply) {
      reply.postMessage(hidden.length);
      return;
    }
    // Thumbnails mount on demand so large decks do not render every slide eagerly.
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          if (entry.isIntersecting && viewer === current) {
            const button = entry.target as HTMLButtonElement;
            const h = current.renderThumbnailToContainer(Number(button.dataset.index), button, {
              width: 100,
            });
            if (h) handles.push(h);
            observer.unobserve(button);
          }
        }),
      { root: thumbs },
    );
    handles.push({ dispose: () => observer.disconnect() });
    hidden.forEach((concealed, i) => {
      const button = document.createElement('button');
      button.dataset.index = String(i);
      const label = concealed ? labels.viewHidden : labels.slide;
      button.ariaLabel = label.replace('{number}', String(i + 1));
      button.setAttribute('aria-current', String(i === first));
      button.onclick = () => void show(i);
      thumbs.append(button);
      if (concealed) {
        button.className = 'hidden-slide';
        button.textContent = button.ariaLabel;
      } else observer.observe(button);
    });
  } catch {
    reply?.postMessage(0);
    if (viewer === current) status.textContent = labels.failed;
  } finally {
    reply?.close();
  }
});
