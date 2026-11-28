import { homedir } from 'node:os'
import { findBookmarkSources, readBookmarkSource, readExportedBookmarks } from '../desktop/src/main/browser/bookmark-import'
import { defaultBrowserHomepage } from '../desktop/src/main/browser/browser-homepage'

const places = { platform: process.platform, home: homedir(), env: process.env }
const [action, input] = process.argv.slice(2)

async function run() {
  switch (action) {
    case 'homepage':
      return input ? defaultBrowserHomepage(input, places) : null
    case 'bookmark-sources':
      return findBookmarkSources(places)
    case 'bookmark-read':
      if (!input) throw new Error('Missing bookmark source')
      return readBookmarkSource(input, places)
    case 'bookmark-file':
      if (!input) throw new Error('Missing bookmarks file')
      return readExportedBookmarks(input)
    default:
      throw new Error('Unknown browser preferences action')
  }
}

process.stdout.write(JSON.stringify(await run()))
