import './globals.css';

export const metadata = { title: 'Moorly', description: 'A booking engine that cannot double-book.' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
