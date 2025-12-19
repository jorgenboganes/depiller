import type { Metadata } from "next";
import { Fira_Code } from "next/font/google";
import "./globals.css";

const firaCode = Fira_Code({
	subsets: ["latin"],
	display: "swap",
	variable: "--font-app",
	weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
	title: "Depiller :: Minimalist linting",
};

export default function RootLayout({
	children,
}: Readonly<{
	children: React.ReactNode;
}>) {
	return (
		<html lang="en" className={firaCode.variable}>
			<body className="h-screen w-screen overflow-hidden">
				<div className="h-full w-full min-h-0 p-6 ">{children}</div>
			</body>
		</html>
	);
}
