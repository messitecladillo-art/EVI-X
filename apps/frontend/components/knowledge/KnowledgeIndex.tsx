'use client';
import { useEffect, useMemo, useState } from 'react';
import { useKnowledge } from './KnowledgeProvider';
import { DOMAINS } from './domains';
import KnowledgeEntryView from './KnowledgeEntryView';
import styles from './Knowledge.module.css';

function KnowledgeGlyph({ kind, size = 16, tile = false }: { kind: 'book' | 'search' | 'close' | 'star'; size?: number; tile?: boolean }) {
  const svg = (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.55} strokeLinecap="round" strokeLinejoin="round" shapeRendering="geometricPrecision" aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
      {kind === 'book' && (<><path d="M4.5 5.5h5.8a2.7 2.7 0 0 1 2.7 2.7v11.3a2 2 0 0 0-2-2H4.5V5.5z" fill="var(--evix-icon-teal-fill, rgba(0,121,111,0.14))" stroke="none" /><path d="M4.5 5.5h5.8a2.7 2.7 0 0 1 2.7 2.7v11.3a2 2 0 0 0-2-2H4.5V5.5z" /><path d="M19.5 5.5h-5.8a2.7 2.7 0 0 0-2.7 2.7v11.3a2 2 0 0 1 2-2h6.5V5.5z" /><path d="M7.5 9.5h2.2M14.3 9.5h2.2" stroke="var(--evix-icon-gold, #c4933f)" /></>)}
      {kind === 'search' && (<><circle cx="10.8" cy="10.8" r="6.4" fill="var(--evix-icon-teal-fill, rgba(0,121,111,0.12))" stroke="none" /><circle cx="10.8" cy="10.8" r="6.4" /><path d="M15.6 15.6L20 20" stroke="var(--evix-icon-gold, #c4933f)" strokeWidth={1.75} /></>)}
      {kind === 'close' && <path d="M7 7l10 10M17 7L7 17" />}
      {kind === 'star' && (<><polygon points="12 3.6 14.5 8.8 20.2 9.6 16.1 13.6 17.1 19.3 12 16.6 6.9 19.3 7.9 13.6 3.8 9.6 9.5 8.8 12 3.6" fill="var(--evix-icon-gold-fill, rgba(196,147,63,0.18))" stroke="var(--evix-icon-gold, #c4933f)" /></>)}
    </svg>
  );
  if (tile) {
    return <span className={styles.glyphTile} aria-hidden="true">{svg}</span>;
  }
  return svg;
}

const DOMAIN_SORT_PRIORITY: Record<string, number> = {
  stats: 0,
  research: 1,
  ml: 2,
  social: 3,
  math: 4,
  geography: 5,
  philosophy: 6,
  computing: 7,
};

export default function KnowledgeIndex() {
  const knowledge = useKnowledge();
  const [query, setQuery] = useState(''), [domain, setDomain] = useState(''), [favoriteOnly, setFavoriteOnly] = useState(false), [response, setResponse] = useState<{query:string;ids:string[]} | null>(null), [selectedId, setSelectedId] = useState('');
  const { search } = knowledge;
  useEffect(() => {
    let current = true;
    if (!query.trim()) return;
    const timer = setTimeout(() => { void search(query).then(hits => { if (current) { setResponse({query,ids:hits.map(hit => hit.entry.id)}); if (hits[0]) setSelectedId(hits[0].entry.id); } }).catch(() => { if (current) setResponse({query,ids:[]}); }); }, 100);
    return () => { current = false; clearTimeout(timer); };
  }, [query, search]);
  const resultIds = useMemo(() => query.trim() ? response?.query === query ? response.ids : [] : null, [query,response]);
  const entries = useMemo(() => knowledge.entries.filter(entry => (!domain || entry.domain === domain) && (!favoriteOnly || knowledge.favorites.includes(entry.id)) && (!resultIds || resultIds.includes(entry.id))).sort((a, b) => {
    if (resultIds) return resultIds.indexOf(a.id) - resultIds.indexOf(b.id);
    const pa = DOMAIN_SORT_PRIORITY[a.domain] ?? 9;
    const pb = DOMAIN_SORT_PRIORITY[b.domain] ?? 9;
    return pa !== pb ? pa - pb : a.name.localeCompare(b.name, 'zh-CN');
  }), [knowledge.entries, knowledge.favorites, domain, favoriteOnly, resultIds]);
  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0];
  const searching = !!query.trim() && response?.query !== query;
  const filtered = !!query.trim() || !!domain || favoriteOnly;
  const resetFilters = () => { setQuery(''); setDomain(''); setFavoriteOnly(false); };
  const choose = (id:string) => { setSelectedId(id); const entry=knowledge.entries.find(item=>item.id===id); if(entry)knowledge.recordVisit(entry); };
  const chooseRelated = (id:string) => { resetFilters(); choose(id); };
  return <section className={styles.index} data-self-styled>
    <header className={styles.indexHeader}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <KnowledgeGlyph kind="book" tile size={20} />
        <div>
          <p className={styles.indexCaption}>实证研究方法与统计概念库</p>
          <h2>查概念，也查依据。</h2>
        </div>
      </div>
      <div className={styles.searchBox}>
        <KnowledgeGlyph kind="search" size={16} />
        <input disabled={!knowledge.ready} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索统计方法、量表检验、英文术语或缩写…" aria-label="搜索知识索引"/>
        <button disabled={!query} onClick={() => setQuery('')} aria-label="清空索引搜索"><KnowledgeGlyph kind="close" size={14} /></button>
      </div>
    </header>
    <div className={styles.domainFilters} aria-label="知识学科">
      <button aria-pressed={!domain} onClick={() => setDomain('')}>全部学科</button>
      {Object.entries(DOMAINS).map(([id, name]) => <button key={id} aria-pressed={domain === id} onClick={() => setDomain(id)}>{name}</button>)}
      <button className={styles.favoriteFilter} aria-pressed={favoriteOnly} onClick={() => setFavoriteOnly(value => !value)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
        <KnowledgeGlyph kind="star" size={13} />
        <span className={styles.srGlyph}>☆ </span>收藏
      </button>
    </div>
    <div className={styles.indexSummary}><span role="status">{!knowledge.ready ? '正在准备知识库…' : searching ? '正在检索…' : `找到 ${entries.length} 个概念`}</span>{filtered ? <button onClick={resetFilters}>重置筛选</button> : <span>{knowledge.entries.length} 个概念 · {Object.keys(DOMAINS).length} 个学科 · 统计与调研方法优先</span>}</div>
    <div className={styles.indexBody}><div className={styles.indexList} aria-label="概念列表">{entries.map(entry => <button className={styles.result} key={entry.id} aria-pressed={selected?.id === entry.id} onClick={() => choose(entry.id)}><span className={styles.eyebrow}>{DOMAINS[entry.domain]}</span><strong>{entry.name}</strong><small>{entry.englishName}</small><p>{entry.definition}</p></button>)}{entries.length === 0 && <p className={styles.empty}>{searching ? '正在检索…' : favoriteOnly ? '当前筛选下还没有收藏。' : '没有匹配的概念，试试别名或完整名称。'}</p>}</div><div className={styles.indexDetail}>{selected ? <KnowledgeEntryView entry={selected} favorite={knowledge.favorites.includes(selected.id)} onFavorite={() => knowledge.toggleFavorite(selected.id)} onRelated={chooseRelated}/> : <div className={styles.detailEmpty}><KnowledgeGlyph kind="search" tile size={22} /><h3>{!knowledge.ready || searching ? '正在查找概念' : '换个关键词试试'}</h3><p>{favoriteOnly ? '切换到全部概念，找到需要的内容再收藏。' : '支持中文、英文名称和常见缩写。'}</p>{filtered && !searching && <button onClick={resetFilters}>查看全部概念</button>}</div>}</div></div>
  </section>;
}
