import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getEnv } from "@/lib/config/env";
import { LOCAL_DOCUMENT_REDIRECT_HEADER, localDocumentDestination } from "@/lib/http/local-document-origin";
import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/ui/theme";
import { ThemeRuntime } from "@/components/nexus/theme-runtime";
import "./globals.css";
import "@/components/nexus/account-enhancements.css";
import "@/components/nexus/interaction-motion.css";
import "@/components/nexus/theme-transition.css";

const brandMetadata: Metadata = {
  title: {
    default: "Kinlume — Meet the people you didn't know you needed",
    template: "%s · Kinlume"
  },
  description: "An AI-native network that finds meaningful people, opportunities, and collaborations outside your usual circle.",
  applicationName: "Kinlume",
  manifest: "/manifest.webmanifest?v=kinlume-2",
  icons: {
    icon: [{ url: "/icon.svg?v=kinlume-2", type: "image/svg+xml" }],
    apple: [{ url: "/apple-touch-icon.png?v=kinlume-2", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    siteName: "Kinlume",
    title: "Kinlume — Meet the people who move you forward",
    description: "Discover meaningful people, opportunities, and collaborations outside your usual circle.",
    images: [{ url: "/kinlume-social.png?v=kinlume-2", width: 1200, height: 630, alt: "Kinlume — Your next chapter starts with a person." }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Kinlume — Meet the people who move you forward",
    images: [{ url: "/kinlume-social.png?v=kinlume-2", alt: "Kinlume — Your next chapter starts with a person." }],
  },
  appleWebApp: {
    capable: true,
    title: "Kinlume",
    statusBarStyle: "default"
  },
  formatDetection: { telephone: false }
};

export function generateMetadata(): Metadata {
  return { ...brandMetadata, metadataBase: new URL(getEnv().NEXT_PUBLIC_APP_URL) };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content"
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await connection();
  const requestHeaders = await headers();
  const nonce = requestHeaders.get("x-nonce") ?? undefined;
  if (process.env.NODE_ENV === "development") {
    const destination = localDocumentDestination(requestHeaders.get(LOCAL_DOCUMENT_REDIRECT_HEADER), getEnv().NEXTAUTH_URL);
    if (destination) redirect(destination);
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body>
        <ThemeRuntime />
        <a className="skip-link" href="#main-content">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
