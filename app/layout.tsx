import { existsSync } from "node:fs";
import type { Metadata } from "next";
import "./style.css";
import "./dashboard.css";
import "./reports.css";
import "./settings.css";
import "./responsive.css";
import "./readings.css";
import "./server.css";
import "./stats.css";

export const metadata: Metadata = {
  title: "Aligator",
  icons: { icon: "/aligator.svg" },
  description: "Project backups, restore tests and server health",
  robots: { index: false, follow: false },
};
export default function RootLayout({children}: {children: React.ReactNode}) {
  // Self-host the operator's Fontshare copies only when both are available at build time.
  const fonts = ["Supreme-Regular", "Chubbo-Bold"];
  const hasPair = fonts.every(name => existsSync("public/fonts/" + name + ".woff2"));
  return <html lang="en" className="dark" data-theme="dark" data-fonts={hasPair?"fontshare":"system"}>
    {hasPair && <head>
      {fonts.map(name => <link key={name} rel="preload" as="font" type="font/woff2" crossOrigin="anonymous" href={"/fonts/" + name + ".woff2"}/>)}
      <style>{`
        @font-face {font-family:Supreme;src:url("/fonts/Supreme-Regular.woff2") format("woff2");font-weight:400;font-display:swap}
        @font-face {font-family:Chubbo;src:url("/fonts/Chubbo-Bold.woff2") format("woff2");font-weight:700;font-display:swap}
      `}</style>
    </head>}
    <body>{children}</body>
  </html>;
}
