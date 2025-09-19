import express from 'express'
import { fetchJiraStory } from '../jiraClient'

export const jiraRouter = express.Router()

jiraRouter.get('/story/:id', async (req: express.Request, res: express.Response) => {
  const issueId = req.params.id
  if (!issueId) {
    res.status(400).json({ error: 'Issue id is required' })
    return
  }

  try {
    const story = await fetchJiraStory(issueId)
    res.json(story)
  } catch (err: any) {
    console.error('Error fetching Jira story:', err?.message || err)
    res.status(502).json({ error: err?.message || 'Failed to fetch Jira story' })
  }
})
