<template>
  <section class="board-bom" aria-label="Extracted board BOM">
    <div class="bom-heading">
      <div>
        <h3>Board BOM</h3>
        <p>{{ bom.rows.length }} line items · {{ componentCount }} components</p>
      </div>
      <div v-if="bom.rows.length" class="bom-actions">
        <button type="button" @click="downloadCsv">Download CSV</button>
        <button type="button" @click="emit('useCsv', boardBomCsv(bom.rows))">Use in stock check</button>
      </div>
    </div>
    <p v-if="!bom.rows.length">No footprints are included in this board’s BOM.</p>
    <p v-if="skippedCount">
      Skipped {{ bom.skipped.doNotPopulate }} marked do not populate and
      {{ bom.skipped.excludedFromBom }} excluded from BOM.
    </p>
    <p v-if="missingCount" class="bom-warning">
      {{ missingCount }} {{ missingCount === 1 ? 'line has' : 'lines have' }} no MPN.
      Add the part numbers before checking stock for those lines.
    </p>
    <p v-if="bom.rows.length - missingCount > 50" class="bom-warning">
      Stock checks accept up to 50 numbered lines at a time. Use the CSV to check smaller batches.
    </p>
    <div v-if="bom.rows.length" class="bom-table" tabindex="0" aria-label="PCB component list">
      <table>
        <thead>
          <tr><th>References</th><th>Qty</th><th>Part number</th><th>Value</th><th>Footprint</th></tr>
        </thead>
        <tbody>
          <tr v-for="({ row, passive }, index) in annotatedRows" :key="index">
            <td>{{ row.reference || '—' }}</td>
            <td>{{ row.quantity }}</td>
            <td>
              <span :class="{ 'bom-warning': !row.part_number }">{{ row.part_number || 'Missing MPN' }}</span>
              <small v-if="row.manufacturer">{{ row.manufacturer }}</small>
            </td>
            <td>
              {{ row.value || passive?.nominal || '—' }}
              <small v-if="passive" class="passive-tag">Passive · {{ passive.label }}</small>
            </td>
            <td>{{ row.footprint || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { boardBomCsv } from './boardBom.js'
import { identifyPassive } from '../passiveParts.js'

const props = defineProps({
  bom: { type: Object, required: true },
  filename: { type: String, required: true },
})
const emit = defineEmits(['useCsv'])
const componentCount = computed(() => props.bom.rows.reduce((total, row) => total + row.quantity, 0))
const missingCount = computed(() => props.bom.rows.filter(row => !row.part_number).length)
const skippedCount = computed(() => props.bom.skipped.doNotPopulate + props.bom.skipped.excludedFromBom)
const annotatedRows = computed(() => props.bom.rows.map(row => ({ row, passive: identifyPassive(row) })))

function downloadCsv() {
  const url = URL.createObjectURL(new Blob([boardBomCsv(props.bom.rows, { spreadsheet: true })], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = props.filename.replace(/\.kicad_pcb$/, '') + '-bom.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<style scoped>
.board-bom { padding: 1rem; border-top: 1px solid var(--border); }
.bom-heading, .bom-actions { display: flex; justify-content: space-between; align-items: center; gap: .5rem; flex-wrap: wrap; }
h3 { margin: 0; font-size: 1rem; }
p, small { color: var(--text-muted); font-size: .8rem; }
p { margin: .3rem 0; }
small { display: block; }
.passive-tag { width: fit-content; padding: .15rem .35rem; margin-top: .25rem; border-radius: .25rem; background: var(--mint-dim); color: var(--mint); }
button { padding: .4rem .55rem; border: 1px solid var(--border); border-radius: .45rem; background: var(--surface-2); color: var(--text); cursor: pointer; font-size: .8rem; }
button:last-child { color: var(--mint); background: var(--mint-dim); }
.bom-warning { color: #fcd34d; }
.bom-table { overflow: auto; max-height: 20rem; margin-top: .65rem; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: .8rem; }
th, td { padding: .45rem; border-bottom: 1px solid var(--border); vertical-align: top; overflow-wrap: anywhere; }
th { position: sticky; top: 0; background: var(--surface-2); }
</style>
