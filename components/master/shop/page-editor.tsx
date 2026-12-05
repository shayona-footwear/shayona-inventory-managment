'use client'

// Master → Shop → Home page (owner, 4 Dec 2026: "change a section without coding"). The open-source
// Puck editor (https://github.com/puckeditor/puck, MIT): drag sections in from the left, click one to
// change its words, pictures and which articles it shows, reorder them, then Publish. Save keeps a
// draft that retailers do not see. The preview uses the real shop sections and the real articles.
// Loaded only on this screen (retailers' phones never download it).

import { useMemo, useState, useTransition } from 'react'
import { Puck, type Config, type Data, type Field } from '@puckeditor/core'
import '@puckeditor/core/no-external.css'
import { uploadPresigned } from '@vercel/blob/client'
import { publishShopPage, saveShopPageDraft } from '@/app/actions/shop-admin'
import { shrinkPhoto } from '@/lib/photos/shrink'
import { SHOP_SORTS, filterTitle, type ShopFilter } from '@/lib/shop/store-model'
import { defaultShopPage, type BlockProps, type RootProps, type ShopPageData } from '@/lib/shop/page-model'
import { BannerBlock, HeadingBlock, NoticeBlock, ProductGridBlock, ProductRowBlock, TilesBlock } from '@/components/shop/store/blocks'
import { useStore } from '@/components/shop/store/store-context'

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

/** Upload a picture for a banner or tile (shrunk on this computer first, ~150 KB). */
function ImageField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function upload(file: File | undefined) {
    if (!file) return
    setBusy(true); setError(null)
    try {
      const p = await shrinkPhoto(file, 1600)
      const name = file.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 30) || 'picture'
      const blob = await uploadPresigned(`shop/${name}.${p.ext}`, p.blob, { access: 'public', handleUploadUrl: '/api/shop/images/upload', contentType: p.blob.type })
      onChange(blob.url)
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <span style={{ fontSize: 14, fontWeight: 600 }}>{label}</span>
      {/* eslint-disable-next-line @next/next/no-img-element -- Blob picture */}
      {value && <img src={value} alt="" style={{ width: '100%', maxHeight: 120, objectFit: 'cover', borderRadius: 8, border: '1px solid #ddd' }} />}
      <div style={{ display: 'flex', gap: 6 }}>
        <label style={{ cursor: 'pointer', padding: '6px 10px', border: '1px solid #ccc', borderRadius: 8, fontSize: 13, fontWeight: 600, background: '#fff' }}>
          {busy ? 'Uploading…' : value ? 'Change picture' : 'Upload picture'}
          <input type="file" accept="image/*" hidden disabled={busy} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
        </label>
        {value && <button type="button" onClick={() => onChange('')} style={{ padding: '6px 10px', border: '1px solid #ccc', borderRadius: 8, fontSize: 13, background: '#fff' }}>Remove</button>}
      </div>
      {!value && <span style={{ fontSize: 12, color: '#666' }}>No picture: tiles show their first article; banners use the shop colour.</span>}
      {error && <span style={{ fontSize: 12, color: '#b91c1c' }}>{error}</span>}
    </div>
  )
}

function useEditorConfig(): Config {
  const { facets } = useStore()
  return useMemo(() => {
    const opts = (values: string[]) => [{ label: 'Any', value: '' }, ...values.map((v) => ({ label: v, value: v }))]
    const filterField = (label = 'Which articles'): Field<ShopFilter> => ({
      type: 'object',
      label,
      objectFields: {
        discount: { type: 'radio', label: 'Extra discount only', options: [{ label: 'No', value: false }, { label: 'Yes', value: true }] },
        type: { type: 'select', label: 'Type', options: opts(facets.types) },
        segment: { type: 'select', label: 'Segment', options: opts(facets.segments) },
        division: { type: 'select', label: 'Division', options: opts(facets.divisions) },
        codes: { type: 'text', label: 'Article code starts with (e.g. PUB, PUC)' },
        q: { type: 'text', label: 'Words to search (e.g. sandal black)' },
        size: { type: 'select', label: 'Size', options: opts(facets.sizes) },
      },
    } as Field<ShopFilter>)
    const image = (label: string): Field<string> => ({ type: 'custom', label, render: ({ value, onChange }) => <ImageField value={value ?? ''} onChange={onChange} label={label} /> })
    const sortField = { type: 'select' as const, label: 'Order', options: SHOP_SORTS.map((s) => ({ label: s.label, value: s.value })) }
    const limitField = { type: 'number' as const, label: 'How many articles (most 60)', min: 1, max: 60 }

    return {
      categories: {
        top: { title: 'Top of the page', components: ['Banner', 'Notice', 'Heading'] },
        articles: { title: 'Articles', components: ['ProductRow', 'ProductGrid', 'Tiles'] },
      },
      root: {
        fields: {
          announcement: { type: 'text', label: 'Strip at the very top (blank = none)' },
          menu: {
            type: 'array', label: 'Menu (buttons under the search box)', max: 20,
            arrayFields: { label: { type: 'text', label: 'Button name' }, filter: filterField('Opens') },
            defaultItemProps: { label: 'New button', filter: {} },
            getItemSummary: (m: { label?: string }) => m.label || 'Button',
          },
        },
        render: ({ children }: { children: React.ReactNode }) => <div className="space-y-8 bg-background p-3 text-foreground sm:p-4">{children}</div>,
      },
      components: {
        Banner: {
          label: 'Banner',
          fields: {
            image: image('Picture (wide)'),
            title: { type: 'text', label: 'Big words' },
            subtitle: { type: 'textarea', label: 'Small words' },
            buttonText: { type: 'text', label: 'Button (blank = no button)' },
            filter: filterField('Button opens'),
            tone: { type: 'radio', label: 'Colour (without a picture)', options: [{ label: 'Shop blue', value: 'brand' }, { label: 'Dark', value: 'dark' }, { label: 'Light', value: 'light' }] },
            size: { type: 'radio', label: 'Height', options: [{ label: 'Large', value: 'large' }, { label: 'Small', value: 'small' }] },
          },
          defaultProps: { image: '', title: 'New offer', subtitle: '', buttonText: 'Shop now', filter: {}, tone: 'brand', size: 'large' },
          render: (p: BlockProps['Banner']) => <BannerBlock {...p} />,
        },
        Tiles: {
          label: 'Tiles (round or square pictures)',
          fields: {
            title: { type: 'text', label: 'Heading' },
            source: { type: 'select', label: 'Tiles', options: [
              { label: 'Every type (Sandal, Slipper …)', value: 'types' }, { label: 'Every division', value: 'divisions' },
              { label: 'Every segment (Gents, Ladies, Kids)', value: 'segments' }, { label: 'My own tiles (below)', value: 'custom' },
            ] },
            shape: { type: 'radio', label: 'Shape', options: [{ label: 'Round', value: 'circle' }, { label: 'Square', value: 'square' }] },
            tiles: {
              type: 'array', label: 'My own tiles', max: 24,
              arrayFields: { label: { type: 'text', label: 'Name' }, image: image('Picture'), filter: filterField('Opens') },
              defaultItemProps: { label: 'New tile', image: '', filter: {} },
              getItemSummary: (t: { label?: string; filter?: ShopFilter }) => t.label || filterTitle(t.filter ?? {}),
            },
          },
          defaultProps: { title: 'Shop by type', source: 'types', shape: 'circle', tiles: [] },
          render: (p: BlockProps['Tiles']) => <TilesBlock {...p} />,
        },
        ProductRow: {
          label: 'Article row (slides sideways)',
          fields: { title: { type: 'text', label: 'Heading' }, subtitle: { type: 'text', label: 'Small words' }, filter: filterField(), sort: sortField, limit: limitField },
          defaultProps: { title: 'New row', subtitle: '', filter: {}, sort: 'featured', limit: 12 },
          render: (p: BlockProps['ProductRow']) => <ProductRowBlock {...p} />,
        },
        ProductGrid: {
          label: 'Article grid',
          fields: { title: { type: 'text', label: 'Heading' }, filter: filterField(), sort: sortField, limit: limitField },
          defaultProps: { title: 'Articles', filter: {}, sort: 'featured', limit: 24 },
          render: (p: BlockProps['ProductGrid']) => <ProductGridBlock {...p} />,
        },
        Notice: {
          label: 'Notice strip',
          fields: { text: { type: 'textarea', label: 'Words' }, tone: { type: 'radio', label: 'Colour', options: [{ label: 'Blue', value: 'brand' }, { label: 'Green', value: 'green' }, { label: 'Yellow', value: 'amber' }, { label: 'Dark', value: 'dark' }] } },
          defaultProps: { text: 'Free delivery in Surat on orders above 100 pairs', tone: 'green' },
          render: (p: BlockProps['Notice']) => <NoticeBlock {...p} />,
        },
        Heading: {
          label: 'Heading',
          fields: { text: { type: 'text', label: 'Heading' }, subtitle: { type: 'text', label: 'Small words' } },
          defaultProps: { text: 'Heading', subtitle: '' },
          render: (p: BlockProps['Heading']) => <HeadingBlock {...p} />,
        },
      },
    } as unknown as Config
  }, [facets])
}

export function ShopPageEditor({ initial, publishedAt, draftAt }: { initial: ShopPageData | null; publishedAt: string | null; draftAt: string | null }) {
  const config = useEditorConfig()
  const start = useMemo(() => (initial ?? defaultShopPage()) as unknown as Data, [initial])
  const [data, setData] = useState<Data>(start)
  const [status, setStatus] = useState<string>(publishedAt ? `Live since ${new Date(publishedAt).toLocaleString('en-IN')}` : 'Not published yet: retailers see the starting page.')
  const [dirty, setDirty] = useState(false)
  const [gen, setGen] = useState(0) // a new editor after "Starting page" (the editor reads data once)
  const [busy, start2] = useTransition()
  const fmt = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })

  const save = (publish: boolean, d: Data = data) => start2(async () => {
    setStatus(publish ? 'Publishing…' : 'Saving…')
    try {
      if (publish) { const r = await publishShopPage(d); setStatus(`Published at ${fmt(r.publishedAt)} — retailers see it on their next visit.`) }
      else { const r = await saveShopPageDraft(d); setStatus(`Draft saved at ${fmt(r.savedAt)} (retailers still see the published page).`) }
      setDirty(false)
    } catch (e) { setStatus(`Not saved: ${errMsg(e)}`) }
  })

  return (
    <div className="overflow-hidden rounded-2xl border border-border">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground">{dirty ? 'Changes not saved yet: Save draft or Publish.' : status}{!dirty && draftAt && !publishedAt ? ' A draft is saved.' : ''}</p>
        <button type="button" disabled={busy} onClick={() => { if (confirm('Start again from the starting page? Your unsaved changes go.')) { setData(defaultShopPage() as unknown as Data); setGen((g) => g + 1); setDirty(true) } }}
          className="h-9 rounded-lg border border-border px-3 font-semibold hover:bg-muted disabled:opacity-50">Starting page</button>
        <button type="button" disabled={busy} onClick={() => save(false)} className="h-9 rounded-lg border border-border px-3 font-semibold hover:bg-muted disabled:opacity-50">Save draft</button>
        <button type="button" disabled={busy} onClick={() => save(true)} className="h-9 rounded-lg bg-primary px-4 font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">Publish</button>
      </div>
      <div className="bg-white text-zinc-900">
        <Puck
          key={gen}
          config={config}
          data={data}
          onChange={(d) => { setData(d); setDirty(true) }}
          onPublish={(d) => save(true, d)}
          headerTitle="Shop home page"
          height="calc(100dvh - 15rem)"
          viewports={[{ width: 390, height: 'auto', label: 'Phone', icon: 'Smartphone' }, { width: 1280, height: 'auto', label: 'Computer', icon: 'Monitor' }]}
          renderHeaderActions={() => <></>}
        />
      </div>
    </div>
  )
}

export type { RootProps }
