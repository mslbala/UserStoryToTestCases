import fetch from 'node-fetch'

export interface JiraStory {
  id: string
  title: string
  description?: string
  acceptanceCriteria?: string
}

function getAuthHeader() {
  const email = process.env.JIRA_EMAIL
  const token = process.env.JIRA_API_TOKEN
  if (!email || !token) return null
  const credentials = Buffer.from(`${email}:${token}`).toString('base64')
  return `Basic ${credentials}`
}

export async function fetchJiraStory(issueId: string): Promise<JiraStory> {
  const base = process.env.JIRA_BASE_URL
  if (!base) throw new Error('JIRA_BASE_URL not configured')

  const auth = getAuthHeader()
  if (!auth) throw new Error('JIRA_EMAIL or JIRA_API_TOKEN not configured')

  // Request commonly needed fields: summary, description
  const url = `${base.replace(/\/$/, '')}/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=summary,description`

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: auth,
      Accept: 'application/json'
    }
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Jira API error ${res.status}: ${text}`)
  }

  const data: any = await res.json()

  const title = data?.fields?.summary || ''

  // description in Jira Cloud can be nested content; try to extract plain text if possible
  let description = ''
  try {
    const descField = data?.fields?.description
    // Helper: flatten text from a node
    const extractText = (node: any): string => {
      if (!node) return ''
      if (typeof node === 'string') return node
      if (node.type === 'text' && typeof node.text === 'string') return node.text
      if (Array.isArray(node.content)) return node.content.map(extractText).join('')
      return ''
    }

    // Render ADF nodes to plain text with simple formatting
    const renderNodes = (nodes: any[], opts?: { indent?: number; orderedPrefix?: number[] }): string => {
      if (!nodes || nodes.length === 0) return ''
      const out: string[] = []
      const indent = opts?.indent || 0
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        switch (node.type) {
          case 'heading': {
            const text = extractText(node)
            out.push(text)
            out.push('')
            break
          }
          case 'paragraph': {
            const text = extractText(node)
            out.push(text)
            break
          }
          case 'bulletList': {
            const items = node.content || []
            for (const item of items) {
              // listItem usually contains a paragraph and maybe nested lists
              const paragraph = (item.content || []).find((c: any) => c.type === 'paragraph')
              const text = extractText(paragraph)
              out.push(`${'  '.repeat(indent)}• ${text}`)
              // render nested lists inside listItem
              const nested = (item.content || []).filter((c: any) => c.type === 'bulletList' || c.type === 'orderedList')
              for (const n of nested) {
                out.push(renderNodes(n.content || [], { indent: indent + 1 }))
              }
            }
            out.push('')
            break
          }
          case 'orderedList': {
            const start = (node.attrs && node.attrs.start) || 1
            const items = node.content || []
            for (let idx = 0; idx < items.length; idx++) {
              const item = items[idx]
              const paragraph = (item.content || []).find((c: any) => c.type === 'paragraph')
              const text = extractText(paragraph)
              out.push(`${'  '.repeat(indent)}${start + idx}. ${text}`)
              const nested = (item.content || []).filter((c: any) => c.type === 'bulletList' || c.type === 'orderedList')
              for (const n of nested) {
                out.push(renderNodes(n.content || [], { indent: indent + 1 }))
              }
            }
            out.push('')
            break
          }
          case 'rule': {
            out.push('----')
            break
          }
          case 'hardBreak': {
            out.push('')
            break
          }
          default: {
            // fallback: try to extract text from node.content
            if (node.content) {
              out.push(extractText(node))
            }
          }
        }
      }
      return out.filter((l) => l !== null && l !== undefined).join('\n')
    }

    if (typeof descField === 'string') {
      description = descField
    } else if (descField && Array.isArray(descField.content)) {
      // Try to locate an "Acceptance Criteria" heading and extract the following nodes as that section
      const rootNodes = descField.content

      const findAcceptanceSection = (): string | null => {
        for (let i = 0; i < rootNodes.length; i++) {
          const node = rootNodes[i]
          if (node.type === 'heading') {
            const headingText = extractText(node).trim()
            if (/^\s*(Acceptance Criteria|Acceptance criteria|Acceptance|AC)\s*[:\-]?\s*$/i.test(headingText)) {
              // collect following nodes until next heading of same or higher level
              const collected: any[] = []
              for (let j = i + 1; j < rootNodes.length; j++) {
                const next = rootNodes[j]
                if (next.type === 'heading') break
                collected.push(next)
              }
              return renderNodes(collected)
            }
          }
        }
        return null
      }

      const ac = findAcceptanceSection()
      if (ac && ac.trim().length > 0) {
        description = renderNodes(rootNodes) // full description
        // set acceptanceCriteria separately below using ac
        // we'll assign acceptanceCriteria after the try block
        // temporarily stash in a symbol on data
        ;(data as any).__extractedAcceptance = ac
      } else {
        description = renderNodes(rootNodes)
      }
    }
  } catch (e) {
    description = ''
  }

  // Acceptance criteria: map the rendered description (ADF -> plain text) to acceptanceCriteria
  // This extracts all "text" fields in order and preserves headings, numbered lists, and bullet lists.
  let acceptanceCriteria = ''
  if (description && description.trim().length > 0) {
    acceptanceCriteria = description.trim()
  } else if ((data as any).__extractedAcceptance) {
    // fallback to explicit extracted AC if description was empty
    acceptanceCriteria = (data as any).__extractedAcceptance
  } else {
    // final fallback: try heuristic from raw JSON fields
    if (data && typeof data === 'object') {
      const rawText = JSON.stringify(data)
      const acMatch = rawText.match(/(?:(?:Acceptance Criteria|Acceptance criteria|AC):?\s*)([\s\S]{10,})/i)
      if (acMatch) acceptanceCriteria = acMatch[1].trim()
    }
  }

  return {
    id: issueId,
    title,
    // per request: do not map description to form data; keep description empty
    description: '',
    acceptanceCriteria
  }
}
