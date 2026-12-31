import '@fontsource-variable/inter';
import './globals.css';
import icono from '@/biblioteca-imagenes/correccion/admicash-5-icono-192.png';
import ConexionServidor from '@/components/ConexionServidor';
import LimpiadorCacheCliente from '@/components/LimpiadorCacheCliente';

export const metadata = {
  title: 'Admicash · Control de cajas',
  description: 'Sistema de punto de venta y control de caja',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Admicash',
  },
  icons: {
    icon: icono.src,
    apple: icono.src,
  },
  other: {
    google: 'notranslate',
  },
};

export const viewport = {
  themeColor: '#012233',
};

export default function RootLayout({ children }) {
  return (
    <html lang="es" translate="no" className="notranslate">
      <body className="min-h-screen bg-slate-50 text-slate-900 font-sans antialiased">
        <LimpiadorCacheCliente />
        <ConexionServidor>{children}</ConexionServidor>
      </body>
    </html>
  );
}
