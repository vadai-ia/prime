import "server-only";
import { Document, Image, Page, StyleSheet, renderToBuffer } from "@react-pdf/renderer";

// Un CV que llega como foto (WhatsApp) se guarda como PDF de una página: así el bucket `cvs`, el enlace
// de la ficha y la calificación con IA (Claude lee PDF escaneados) siguen igual que con un PDF.

const s = StyleSheet.create({
  page: { padding: 18, backgroundColor: "#ffffff" },
  image: { width: "100%", height: "100%", objectFit: "contain" },
});

export const CV_IMAGE_FORMATS = { "image/jpeg": "jpg", "image/png": "png" } as const;
export type CvImageMime = keyof typeof CV_IMAGE_FORMATS;

export function isCvImage(mime: string): mime is CvImageMime {
  return mime in CV_IMAGE_FORMATS;
}

export async function imageToPdf(bytes: Uint8Array, mime: CvImageMime): Promise<Uint8Array> {
  const buffer = await renderToBuffer(
    <Document title="CV">
      <Page size="LETTER" style={s.page}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- Image de react-pdf, no de HTML: no tiene alt */}
        <Image style={s.image} src={{ data: Buffer.from(bytes), format: CV_IMAGE_FORMATS[mime] }} />
      </Page>
    </Document>,
  );
  return new Uint8Array(buffer);
}
