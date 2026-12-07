import { notFound } from 'next/navigation';
import { getMenu, getMenuItem } from '../../../../lib/catalog.js';
import MenuItemDetail from './MenuItemDetail.jsx';
import './menu-item.css';

// Static export: one page per published menu item (menu/query-index.json). Items published
// later appear after the next build (publish → CI rebuild). The signed-in/loyalty prompt is
// per-visitor, so MenuItemDetail decides it client-side from /api/me.
export const dynamicParams = false;

export async function generateStaticParams() {
  const items = await getMenu();
  return items.map((item) => ({ slug: item.slug }));
}

export async function generateMetadata({ params }) {
  const { slug } = await params;
  const item = await getMenuItem(slug);
  return { title: item ? `${item.name} — Stacked` : 'Menu — Stacked' };
}

export default async function MenuItemPage({ params }) {
  const { slug } = await params;
  const item = await getMenuItem(slug);
  if (!item) notFound();

  return (
    <main className="menu-item">
      <div className="menu-item-inner">
        <div className="menu-item-media">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.image} alt={item.name} />
          {item.special && <span className="menu-item-badge">Special</span>}
        </div>
        <div className="menu-item-body">
          <h1 className="menu-item-name">{item.name}</h1>
          <p className="menu-item-desc">{item.description}</p>
          <MenuItemDetail item={item} />
        </div>
      </div>
    </main>
  );
}
