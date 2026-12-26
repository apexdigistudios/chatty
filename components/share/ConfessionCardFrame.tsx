'use client';

import type { Ref } from "react";
import { confessionCategoryLabel } from "@/types/models";
import {
  CONFESSION_CARD_EXPORT_HEIGHT,
  CONFESSION_CARD_EXPORT_WIDTH,
  getConfessionFontSize,
  getConfessionTheme,
} from "@/lib/confession-themes";

interface ConfessionCardFrameProps {
  content: string;
  bgStyle?: string | null;
  category: string;
  schoolName?: string | null;
  mode?: "preview" | "export";
  className?: string;
  captureRef?: Ref<HTMLDivElement>;
  ariaHidden?: boolean;
}

export function ConfessionCardFrame({
  content,
  bgStyle,
  category,
  schoolName,
  mode = "preview",
  className = "",
  captureRef,
  ariaHidden = false,
}: ConfessionCardFrameProps) {
  const theme = getConfessionTheme(bgStyle);
  const exportMode = mode === "export";
  const fontSize = getConfessionFontSize(content);
  const clampContent = content.length > 280;
  const schoolLabel = schoolName?.trim() || null;
  const badgeBorder = theme.textColor === "#ffffff"
    ? "rgba(255,255,255,.3)"
    : "rgba(24,24,27,.22)";

  return (
    <div
      ref={captureRef}
      data-confession-card-frame
      role="img"
      aria-hidden={ariaHidden}
      aria-label={`${confessionCategoryLabel(category)} confession${schoolLabel ? ` from ${schoolLabel}` : ""}`}
      className={`relative mx-auto flex flex-col overflow-hidden text-center ${exportMode ? "" : "aspect-[4/5] w-full max-w-[380px]"} ${className}`}
      style={{
        width: exportMode ? `${CONFESSION_CARD_EXPORT_WIDTH}px` : undefined,
        height: exportMode ? `${CONFESSION_CARD_EXPORT_HEIGHT}px` : undefined,
        aspectRatio: `${CONFESSION_CARD_EXPORT_WIDTH} / ${CONFESSION_CARD_EXPORT_HEIGHT}`,
        containerType: "inline-size",
        flexShrink: 0,
        ...(exportMode
          ? {
              position: "fixed" as const,
              inset: 0,
              zIndex: -1,
              pointerEvents: "none" as const,
              opacity: 1,
              transform: "scale(0.01)",
              transformOrigin: "top left",
            }
          : {}),
      }}
    >
      <div
        className="flex h-full min-h-0 w-full flex-col items-center justify-between overflow-hidden"
        style={{
          background: theme.background,
          color: theme.textColor,
          borderRadius: "6.3cqw",
          padding: "7.407407cqw",
          fontFamily: '"Nunito Variable", Nunito, sans-serif',
        }}
      >
        <div className="flex w-full flex-wrap justify-center" style={{ gap: "1.2cqw" }}>
          <span
            className={`max-w-full truncate rounded-full font-extrabold ${theme.badgeStyle}`}
            style={{ fontSize: "1.85cqw", padding: "1.1cqw 2.5cqw", border: `0.3cqw solid ${badgeBorder}` }}
          >
            {confessionCategoryLabel(category)}
          </span>
          {schoolLabel && (
            <span
              className={`max-w-full truncate rounded-full font-extrabold ${theme.badgeStyle}`}
              style={{ fontSize: "1.85cqw", padding: "1.1cqw 2.5cqw", border: `0.3cqw solid ${badgeBorder}` }}
            >
              {schoolLabel}
            </span>
          )}
        </div>

        <div className="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden" style={{ padding: "2cqw 0" }}>
          <p
            className="w-full whitespace-pre-wrap break-words font-extrabold leading-[1.2]"
            style={{
              fontSize: `${(fontSize / CONFESSION_CARD_EXPORT_WIDTH) * 100}cqw`,
              overflowWrap: "anywhere",
              textAlign: "justify",
              textAlignLast: "center",
              textJustify: "inter-word",
              ...(clampContent
                ? {
                    display: "-webkit-box",
                    WebkitBoxOrient: "vertical",
                    WebkitLineClamp: 16,
                    overflow: "hidden",
                  }
                : {}),
            }}
          >
            {content}
          </p>
        </div>

        <span
          className="shrink-0 font-extrabold opacity-65"
          style={{ fontSize: "1.7cqw", letterSpacing: "0.2em", marginTop: "3cqw" }}
        >
          GIST ME
        </span>
      </div>
    </div>
  );
}
