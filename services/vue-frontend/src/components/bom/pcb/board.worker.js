import { buildBoardGeometry, parseBoard } from './boardGeometry.js'
import { extractBoardBom } from './boardBom.js'

self.onmessage = ({ data }) => {
  try {
    const board = parseBoard(data)
    self.postMessage({ bom: extractBoardBom(board), stage: 'geometry' })
    const model = buildBoardGeometry(board)
    self.postMessage({ model }, model.batches.map(batch => batch.vertices.buffer))
  } catch (error) {
    self.postMessage({ error: error.message })
  }
}
