// Anatomy database for the NPC.
// Loads the labelled surface parts (699 Z-Anatomy parts), the organ mesh parts (135,
// 33 organ groups) and the full atlas index (2,952 labelled structures) built by
// tools/build_anatomy.py.  Every triangle of NPC_Body and NPC_Organs maps to a label.
//
//   surfaceByIdx(triIndex) -> surface part record   (npc_part_tris.bin)
//   organByIdx(triIndex)   -> organ structure       (npc_organ_tris.bin)
//   groups[organId]        -> gameplay rule for the organ

const SIDE_WORD = { left: 'Left', right: 'Right', center: '' };

export function formatPartLabel(p) {
  if (!p) return 'Unknown structure';
  const w = SIDE_WORD[p.side] || '';
  if (!w) return p.name;
  // teeth: "Upper medial incisor" + left -> "Upper left medial incisor"
  if (/^(Upper|Lower) /.test(p.name)) return p.name.replace(/^(\w+) /, `$1 ${p.side} `);
  return `${w} ${p.name.charAt(0).toLowerCase()}${p.name.slice(1)}`;
}

export function formatOrganLabel(o) {
  if (!o) return 'Unknown organ';
  return formatPartLabel(o);
}

export function formatCode(rec) {
  if (!rec) return '';
  const bits = [];
  if (rec.ta2) bits.push('TA2 ' + rec.ta2);
  if (rec.latin) bits.push(rec.latin);
  return bits.join(' · ');
}

// zone rules for deep stabs that miss every organ mesh (vessels are curves in Z-Anatomy,
// so the neck rule stands for the carotid artery / jugular vein).
export const ZONE_RULES = {
  neck: {
    name: 'Great vessels of the neck (carotid artery / jugular vein)',
    fatal: 40, cause: 'neck vessel haemorrhage', bleed: 0.02, internal: 0.006, pain: 0.7,
    note: 'A deep stab in the neck that misses the airway still cuts the great vessels.'
  },
  thigh: {
    name: 'Femoral vessels of the thigh',
    fatal: 90, cause: 'femoral artery haemorrhage', bleed: 0.016, internal: 0.002, pain: 0.6,
    note: 'A deep stab in the thigh can cut the femoral artery.'
  }
};

export async function loadAnatomy(base = './assets/', prefix = 'npc_') {
  const j = (f) => fetch(base + f).then((r) => { if (!r.ok) throw new Error('fetch ' + f + ': ' + r.status); return r.json(); });
  const b = (f) => fetch(base + f).then((r) => { if (!r.ok) throw new Error('fetch ' + f + ': ' + r.status); return r.arrayBuffer(); });
  // v19: prefix selects the NPC model tables (npc_ = Z-Anatomy, npc_dummy_ = rigged anatomy dummy)
  const [partsJ, organsJ, indexJ, partTriBuf, organTriBuf] = await Promise.all([
    j(prefix + 'parts.json'), j(prefix + 'organs.json'), j('anatomy_index.json'),
    b(prefix + 'part_tris.bin'), b(prefix + 'organ_tris.bin')
  ]);
  const partTri = new Uint16Array(partTriBuf);
  const organTri = new Uint16Array(organTriBuf);
  const parts = partsJ.parts;
  const organs = organsJ.parts;
  const groups = organsJ.groups;
  const index = indexJ.structures;

  // lookup of organ groups by id and by name
  const groupByKey = {};
  for (const [k, g] of Object.entries(groups)) {
    groupByKey[k.toLowerCase()] = k;
    groupByKey[g.name.toLowerCase()] = k;
  }
  const organParts = {};
  for (const o of organs) (organParts[o.organ] = organParts[o.organ] || []).push(o);

  const api = {
    parts, partTri, organs, organTri, groups, index, ZONE_RULES,
    counts: { parts: parts.length, organs: organs.length, groups: Object.keys(groups).length, atlas: index.length,
              npcTris: partsJ.tris, organTris: organsJ.tris },
    surfaceByIdx(tri) {
      if (tri == null || tri < 0 || tri >= partTri.length) return null;
      return parts[partTri[tri]] || null;
    },
    organByIdx(tri) {
      if (tri == null || tri < 0 || tri >= organTri.length) return null;
      return organs[organTri[tri]] || null;
    },
    formatPartLabel, formatOrganLabel, formatCode,
    zoneRule(zone) { return ZONE_RULES[zone] || null; },
    // resolve an organ by id or name ("heart", "Heart", "left ventricle" -> structure)
    find(query, limit = 20) {
      const q = String(query || '').trim().toLowerCase();
      if (!q) return [];
      const out = [];
      for (const [k, g] of Object.entries(groups)) {
        const score = k.toLowerCase() === q || g.name.toLowerCase() === q ? 0 : (k.toLowerCase().includes(q) || g.name.toLowerCase().includes(q) ? 1 : 99);
        if (score < 99) out.push({ kind: 'organGroup', id: k, name: g.name, fatal: g.fatal, cause: g.cause, note: g.note, score,
                                    structures: (organParts[k] || []).length });
      }
      for (const o of organs) {
        const hay = [o.name, o.raw, o.organName, o.organ, o.latin, o.ta2].filter(Boolean).join(' ').toLowerCase();
        const s = o.name.toLowerCase() === q ? 0 : (hay.includes(q) ? 1 : 99);
        if (s < 99) out.push({ kind: 'organStructure', id: o.id, name: formatOrganLabel(o), rawName: o.name, side: o.side, organ: o.organ,
                               organName: o.organName, latin: o.latin, ta2: o.ta2, score: s });
      }
      for (const p of parts) {
        const hay = [p.name, p.raw, p.latin, p.ta2, p.region].filter(Boolean).join(' ').toLowerCase();
        const s = p.name.toLowerCase() === q ? 0 : ((p.name.toLowerCase().includes(q) || (p.latin || '').toLowerCase().includes(q)) ? 1 : 99);
        if (s < 99) out.push({ kind: 'surfacePart', id: p.id, name: formatPartLabel(p), rawName: p.name, side: p.side, region: p.region,
                               bone: p.bone, category: p.category, latin: p.latin, ta2: p.ta2, score: s });
      }
      // atlas structures (includes bones, joint ligaments, regions, bonus models)
      for (const st of index) {
        const hay = [st.name, st.latin, st.ta2, st.system].filter(Boolean).join(' ').toLowerCase();
        if (hay.includes(q)) out.push({ kind: 'atlasStructure', name: st.name, side: st.side, system: st.system, path: st.path,
                                        latin: st.latin, ta2: st.ta2, centroid: st.centroid, bbox: st.bbox, surfacePart: st.surfacePart,
                                        organPart: st.organPart, organ: st.organ, score: st.name.toLowerCase().includes(q) ? 2 : 3 });
      }
      out.sort((a, b) => (a.score - b.score) || String(a.name).localeCompare(String(b.name)));
      return out.slice(0, limit);
    },
    // resolve an organ query to organ part record(s).
    // Accepts: "heart", "left eye", "left lung", "Left ventricle", "kidney", "Superior lobe of left lung"...
    // Optional structureQuery narrows within the group.
    resolveOrgan(organQuery, structureQuery = null) {
      const q0 = String(organQuery || '').trim().toLowerCase();
      const m = q0.match(/^(left|right)\s+(.+)$/);
      const sideFilter = m ? m[1] : null;
      const base = m ? m[2] : q0;
      const q = q0;
      let list = null, gid = null;
      // 1. direct structure match on the full query (e.g. "left ventricle", "left white matter of telencephalon")
      const exact = organs.filter((o) => {
        const full = (o.side !== 'center' ? o.side + ' ' : '') + o.name.toLowerCase();
        return full === q || (o.name.toLowerCase() === base && (!sideFilter || o.side === sideFilter || o.name.toLowerCase().includes(sideFilter)));
      });
      const qIsGroup = !!groupByKey[q] || !!groupByKey[base];
      if (exact.length && !qIsGroup) {
        list = exact; gid = exact[0].organ;
      } else {
        gid = groupByKey[q] || groupByKey[base] ||
          Object.keys(groups).find((k) => groups[k].name.toLowerCase() === base || k.includes(base) || groups[k].name.toLowerCase().includes(base)) || null;
        if (gid) {
          list = (organParts[gid] || []).slice();
          if (sideFilter) {
            let f = list.filter((o) => o.side === sideFilter);
            if (!f.length) f = list.filter((o) => o.name.toLowerCase().includes(sideFilter));
            if (f.length) list = f;
          }
        } else {
          // last chance: any structure whose name contains the query
          list = organs.filter((o) => ((o.side !== 'center' ? o.side + ' ' : '') + o.name.toLowerCase()).includes(q));
          if (list.length) gid = list[0].organ;
        }
      }
      if (!list || !list.length) return null;
      if (structureQuery) {
        const sq = String(structureQuery).toLowerCase();
        const f = list.filter((o) => o.name.toLowerCase().includes(sq) || ((o.side !== 'center' ? o.side + ' ' : '') + o.name.toLowerCase()).includes(sq));
        if (f.length) list = f;
      }
      return { group: gid, rule: groups[gid] || null, parts: list };
    }
  };
  return api;
}
