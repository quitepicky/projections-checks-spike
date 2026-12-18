// Checks API spike: what a GITHUB_TOKEN-created check run does. MODE: in-job, consumer or action.
import {appendFileSync, readFileSync} from 'node:fs'

const env = process.env
const repo = env.GITHUB_REPOSITORY
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`
const log = (...lines) => {
  for (const line of lines) {
    console.log(line)
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`)
  }
}

async function api(method, path, body) {
  const response = await fetch(`${env.GITHUB_API_URL}${path.startsWith('/') ? path : `/repos/${repo}/${path}`}`, {
    method,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
    },
    body: body && JSON.stringify(body),
  })
  const text = await response.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = text
  }
  log(`- \`${method} ${path}\` → **${response.status}**${response.ok ? '' : ` ${JSON.stringify(json).slice(0, 400)}`}`)
  return {status: response.status, ok: response.ok, json}
}

const publicSha = '33dddb29373e1d7b3e5735ffc1c5451ff8e24bfe'
const privateSha = '0d4f0ce7b37be3b5173488ddf97a1baf6f880694'
const imageUrls =
  repo === 'agorischek/projections-pr-artifacts-scratch'
    ? {
        'public github.com/raw': `https://github.com/githubnext/projections/raw/${publicSha}/docs/design/images/desktop-surfaces/canvas-light.png`,
        'public raw.githubusercontent.com': `https://raw.githubusercontent.com/githubnext/projections/${publicSha}/docs/design/images/desktop-surfaces/canvas-dark.png`,
        'private github.com/raw (this repo)': `https://github.com/${repo}/raw/${privateSha}/pull/6/compare/services-node.light.png`,
        'private raw.githubusercontent.com (this repo)': `https://raw.githubusercontent.com/${repo}/${privateSha}/pull/6/compare/services-node.dark.png`,
      }
    : {
        'this repo, github.com/raw at a commit': `https://github.com/${repo}/raw/${env.IMAGE_SHA}/spike/image.png`,
        'this repo, raw.githubusercontent.com at a commit': `https://raw.githubusercontent.com/${repo}/${env.IMAGE_SHA}/spike/image.png`,
        'Actions artifact URL (zip, needs sign-in)': `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}/artifacts/0`,
        'another public repo, raw.githubusercontent.com': `https://raw.githubusercontent.com/githubnext/projections/${publicSha}/docs/design/images/desktop-surfaces/canvas-dark.png`,
      }
const images = Object.entries(imageUrls).map(([caption, image_url]) => ({alt: caption, image_url, caption}))
const summaryImages = Object.entries(imageUrls)
  .map(([caption, url]) => `**${caption}** (Markdown in summary):\n\n![${caption}](${url})\n`)
  .join('\n')

// Annotation targets: lines the spike PR changes, unchanged lines of a changed file, files the PR doesn't touch, and a
// path that doesn't exist.
const targets = [
  {path: 'spike/changed.txt', start_line: 2, label: 'changed line of a changed file'},
  {path: 'spike/changed.txt', start_line: 40, label: 'unchanged line of a changed file (outside the hunk)'},
  {path: 'README.md', start_line: 1, label: 'file the PR does not touch'},
  {path: 'services.json', start_line: 3, label: 'file the PR does not touch'},
  {path: 'does/not/exist.ts', start_line: 1, label: 'path that does not exist'},
]
const levels = ['failure', 'warning', 'notice']
function annotations(from, count, tag) {
  return Array.from({length: count}, (_, offset) => {
    const index = from + offset
    const target = targets[index % targets.length]
    return {
      path: target.path,
      start_line: target.start_line,
      end_line: target.start_line,
      annotation_level: levels[index % levels.length],
      title: `Rule ui-never-uses-db (spike #${index + 1})`,
      message: `${tag} annotation ${index + 1}: ${target.label}.`,
      raw_details: `index=${index}`,
    }
  })
}

const actions = [
  {label: 'Re-run comparison', description: 'Spike: does a workflow receive this?', identifier: 'rerun'},
  {label: 'Record exceptions', description: 'Spike: second button', identifier: 'record'},
  {label: 'Open viewer', description: 'Spike: third button', identifier: 'viewer'},
]

async function suiteOwner(checkRunId, headSha) {
  const run = await api('GET', `check-runs/${checkRunId}`)
  const suiteId = run.json?.check_suite?.id
  const runs = await api('GET', `actions/runs?head_sha=${headSha}&per_page=50`)
  const owner = (runs.json?.workflow_runs ?? []).find(workflowRun => workflowRun.check_suite_id === suiteId)
  log(
    `  - check run ${checkRunId} is in check suite ${suiteId} (app ${run.json?.app?.slug}); workflow run owning that suite: ${owner ? `**${owner.name}** #${owner.run_number} (${owner.event}, ${owner.html_url})` : 'none of this SHA’s workflow runs'}`,
    `  - all workflow runs for ${headSha}: ${(runs.json?.workflow_runs ?? []).map(r => `${r.name}/${r.event}/suite ${r.check_suite_id}`).join('; ')}`,
  )
}

async function createCheck(name, headSha, conclusion) {
  const created = await api('POST', 'check-runs', {
    name,
    head_sha: headSha,
    status: 'completed',
    conclusion,
    details_url: runUrl,
    external_id: 'projections-spike',
    output: {
      title: `${name}: 2 rules fail, 125 annotations`,
      summary: `### Structural rules\n\n| Projection | Enforcement | Rules |\n|---|---|---|\n| services | ❌ fail | 3 |\n\nCreated by ${env.GITHUB_WORKFLOW} (${env.GITHUB_EVENT_NAME}) at ${new Date().toISOString()}.\n\n${summaryImages}`,
      text: 'The `text` field: longer Markdown, shown below the summary.',
      annotations: annotations(0, 50, name),
      images,
    },
    actions,
  })
  if (!created.ok) return undefined
  const id = created.json.id
  log(`  - created ${created.json.html_url}`)
  await api('PATCH', `check-runs/${id}`, {
    output: {title: created.json.output.title, summary: created.json.output.summary, annotations: annotations(50, 50, name)},
  })
  await api('PATCH', `check-runs/${id}`, {
    output: {title: created.json.output.title, summary: created.json.output.summary, annotations: annotations(100, 25, name)},
  })
  const listed = await api('GET', `check-runs/${id}/annotations?per_page=100`)
  const after = await api('GET', `check-runs/${id}`)
  log(`  - annotations GET page 1: ${Array.isArray(listed.json) ? listed.json.length : '?'}; output.annotations_count: ${after.json?.output?.annotations_count}`)
  await suiteOwner(id, headSha)
  return id
}

async function inJob() {
  const headSha = event.pull_request.head.sha
  log(`## in-job (pull_request), head ${headSha}, merge ${env.GITHUB_SHA}, fork: ${event.pull_request.head.repo.full_name !== repo}`)
  for (let index = 1; index <= 12; index++) {
    console.log(`::error file=spike/changed.txt,line=2,title=Workflow command error ${index}::error ${index} of 12`)
    console.log(`::warning file=README.md,line=1,title=Workflow command warning ${index}::warning ${index} of 12`)
  }
  log('### Check on the PR head SHA')
  await createCheck('Projections (in-job)', headSha, 'failure')
  log('### Check on the merge commit (GITHUB_SHA)')
  await createCheck('Projections (merge sha)', env.GITHUB_SHA, 'neutral')
  log('### Patch this job’s own check run')
  const jobs = await api('GET', `actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs`)
  const job = (jobs.json?.jobs ?? []).find(candidate => candidate.status === 'in_progress')
  if (job) {
    const checkRunId = job.check_run_url.split('/').pop()
    log(`  - own job check run ${checkRunId} (${job.name})`)
    await api('PATCH', `check-runs/${checkRunId}`, {
      output: {title: 'Own job: patched output', summary: 'Summary written onto the job’s own check run.', annotations: annotations(0, 30, 'own-job')},
    })
  }
}

async function consumer() {
  const workflowRun = event.workflow_run
  const headSha = workflowRun.head_sha
  log(
    `## consumer (workflow_run of ${workflowRun.name} #${workflowRun.run_number}, ${workflowRun.event}), head ${headSha}, head repo ${workflowRun.head_repository.full_name}, pull_requests in payload: ${workflowRun.pull_requests.length}`,
  )
  await createCheck('Projections', headSha, env.SPIKE_CONCLUSION || 'failure')
  log('### A commit status, for comparison')
  await api('POST', `statuses/${headSha}`, {
    state: 'failure',
    context: 'Projections (status)',
    description: '2 rules fail in services (commit status, for comparison)',
    target_url: `${env.GITHUB_SERVER_URL}/${repo}/pulls`,
  })
  log('### Patch the producer job’s check run from the consumer')
  const jobs = await api('GET', `actions/runs/${workflowRun.id}/jobs`)
  for (const job of jobs.json?.jobs ?? []) {
    const checkRunId = job.check_run_url.split('/').pop()
    log(`  - producer job ${job.name}: check run ${checkRunId}, conclusion ${job.conclusion}`)
    await api('PATCH', `check-runs/${checkRunId}`, {
      output: {
        title: 'Producer job: output written by the workflow_run consumer',
        summary: `Written by ${env.GITHUB_WORKFLOW} at ${new Date().toISOString()}.`,
        annotations: annotations(0, 15, 'consumer-on-producer'),
      },
    })
    await api('PATCH', `check-runs/${checkRunId}`, {conclusion: 'failure'})
    const after = await api('GET', `check-runs/${checkRunId}`)
    log(`  - after: conclusion ${after.json?.conclusion}, title ${after.json?.output?.title}, annotations ${after.json?.output?.annotations_count}`)
  }
}

async function requestedAction() {
  const checkRun = event.check_run
  log(`## check_run.${event.action}: ${event.requested_action?.identifier} on ${checkRun.name} (${checkRun.id}) by ${event.sender.login}, app ${checkRun.app?.slug}`)
  await api('PATCH', `check-runs/${checkRun.id}`, {
    output: {
      title: `Clicked “${event.requested_action?.identifier}” at ${new Date().toISOString()}`,
      summary: `A workflow received requested_action \`${event.requested_action?.identifier}\` from ${event.sender.login}: ${runUrl}`,
    },
  })
}

const modes = {'in-job': inJob, consumer, action: requestedAction}
await modes[env.MODE]()
