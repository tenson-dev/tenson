import {
  ArrowReloadHorizontalIcon,
  RotateClockwiseIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@hugeicons/core-free-icons";
import { Button } from "@workspace/ui/components/button";
import { useEffect, useRef } from "react";
import Viewer from "viewerjs";

import "viewerjs/dist/viewer.css";

import { PreviewButton, PreviewControls, type RendererProps } from "./controls";

export default function ImagePreview({
  content,
  name,
  labels,
  onError,
}: RendererProps & { name: string }) {
  const image = useRef<HTMLImageElement>(null);
  const viewer = useRef<Viewer | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(content);
    const element = image.current!;
    // An inline viewer schedules its own load listener. Wait for the image so
    // a closed or replaced preview cannot append a second canvas later.
    element.onload = () => {
      viewer.current = new Viewer(element, {
        inline: true,
        button: false,
        navbar: false,
        title: false,
        toolbar: false,
        keyboard: false,
        navigation: false,
        backdrop: false,
        minWidth: 0,
        minHeight: 0,
        zIndexInline: 0,
      });
    };
    element.src = url;
    return () => {
      element.onload = null;
      viewer.current?.destroy();
      viewer.current = null;
      URL.revokeObjectURL(url);
    };
  }, [content]);
  return (
    <>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <img ref={image} alt={name} className="hidden" onError={onError} />
      </div>
      <PreviewControls>
        <PreviewButton
          label={labels.zoomOut}
          icon={ZoomOutIcon}
          onClick={() => viewer.current?.zoom(-0.25)}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={labels.original}
          title={labels.original}
          onClick={() => viewer.current?.zoomTo(1)}
        >
          1:1
        </Button>
        <PreviewButton
          label={labels.zoomIn}
          icon={ZoomInIcon}
          onClick={() => viewer.current?.zoom(0.25)}
        />
        <span className="mx-2 h-5 w-px bg-border" />
        <PreviewButton
          label={labels.rotate}
          icon={RotateClockwiseIcon}
          onClick={() => viewer.current?.rotate(90)}
        />
        <PreviewButton
          label={labels.reset}
          icon={ArrowReloadHorizontalIcon}
          onClick={() => viewer.current?.reset()}
        />
      </PreviewControls>
    </>
  );
}
