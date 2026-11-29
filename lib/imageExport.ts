interface ImageSourceState {
  image: HTMLImageElement;
  src: string | null;
  srcSet: string | null;
  crossOrigin: string | null;
  loading: HTMLImageElement["loading"];
}

function restoreImageSources(states: ImageSourceState[]): void {
  for (const state of states) {
    if (state.crossOrigin === null) state.image.removeAttribute("crossorigin");
    else state.image.setAttribute("crossorigin", state.crossOrigin);
    if (state.srcSet === null) state.image.removeAttribute("srcset");
    else state.image.setAttribute("srcset", state.srcSet);
    if (state.src === null) state.image.removeAttribute("src");
    else state.image.setAttribute("src", state.src);
    state.image.loading = state.loading;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not prepare an image for export."));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not prepare an image for export."));
    reader.readAsDataURL(blob);
  });
}

async function inlineImage(image: HTMLImageElement): Promise<void> {
  const source = image.currentSrc || image.src;
  if (!source) return;

  image.loading = "eager";
  image.crossOrigin = "anonymous";
  if (!source.startsWith("data:")) {
    const response = await fetch(source, {
      mode: "cors",
      credentials: "same-origin",
      cache: "force-cache",
    });
    if (!response.ok) {
      throw new Error(`Could not load an image for export (${response.status}).`);
    }

    const blob = await response.blob();
    if (!blob.type.startsWith("image/")) {
      throw new Error("An image could not be prepared for export.");
    }

    const dataUrl = await blobToDataUrl(blob);
    image.removeAttribute("srcset");
    image.src = dataUrl;
  }

  await image.decode();
}

export async function inlineImagesForExport(root: HTMLElement): Promise<() => void> {
  const states = Array.from(root.querySelectorAll("img"), (image) => ({
    image,
    src: image.getAttribute("src"),
    srcSet: image.getAttribute("srcset"),
    crossOrigin: image.getAttribute("crossorigin"),
    loading: image.loading,
  }));
  try {
    await Promise.all(states.map(({ image }) => inlineImage(image)));
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  } catch (error) {
    restoreImageSources(states);
    throw error;
  }

  return () => restoreImageSources(states);
}
