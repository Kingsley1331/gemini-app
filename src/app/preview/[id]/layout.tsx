import type { Viewport } from "next";

// "cover" lets apps draw edge to edge on phones with a notch. PreviewClient
// keeps apps that don't handle safe areas inside them.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function PreviewLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
