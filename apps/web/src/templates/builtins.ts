/** Built-in templates for the gallery (written for this app, in the CSV row format). */
import { rowsFromCsv, type Template } from './csv.js';

const H = 'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE\n';

const SOURCES: { id: string; name: string; description: string; color: string; csv: string }[] = [
  {
    id: 'weekly-review',
    name: 'Weekly review',
    description: 'A short ritual to close the week and plan the next one.',
    color: 'teal',
    csv:
      H +
      `task,Clear the inbox,"Process every item: do, schedule, delegate or delete.",2,1,every friday 4pm
task,Review completed tasks,,4,1,every friday 4pm
task,Look at next week’s calendar,,4,1,every friday 4pm
task,Pick three priorities for next week @planning,,1,1,every friday 4pm
task,Update project notes,,4,1,
section,Someday / maybe,Ideas that aren’t ready yet,,,
task,Skim the someday list,Move anything that became relevant.,4,1,every month
`,
  },
  {
    id: 'trip',
    name: 'Trip planning',
    description: 'Bookings, packing and the days around a trip.',
    color: 'sky_blue',
    csv:
      H +
      `section,Before,,,,
task,Book transport,,1,1,
task,Book accommodation,,1,1,
task,Check passport and visas,,2,1,
task,Arrange pet / plant care,,3,1,
section,Packing,,,,
task,Clothes,,4,1,
task,Socks and underwear,,4,2,
task,Rain jacket,,4,2,
task,Toiletries,,4,1,
task,Chargers and adapters @electronics,,4,1,
task,Medication,,2,1,
section,Leaving day,,,,
task,Empty the fridge,,4,1,
task,Take out the trash,,4,1,
task,Lock windows and doors,,2,1,
`,
  },
  {
    id: 'launch',
    name: 'Project launch',
    description: 'A board from idea to launch, with a kick-off checklist.',
    color: 'grape',
    csv: `TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE
meta,view_style,board,,,
section,Ideas,,,,
task,Collect feedback from users,,4,1,
section,To do,,,,
task,Write the brief,"Goal, audience, scope and what success looks like.",1,1,tomorrow
task,Kick-off meeting,,2,1,next monday 10am
task,Send the agenda,,3,2,
section,Doing,,,,
section,Review,,,,
section,Done,,,,
`,
  },
  {
    id: 'moving',
    name: 'Moving home',
    description: 'Everything to sort out before and after a move.',
    color: 'orange',
    csv:
      H +
      `section,Weeks before,,,,
task,Get moving quotes,,2,1,
task,Declutter room by room,,4,1,
task,Order boxes and tape,,4,1,
section,Admin,,,,
task,Change address with the bank,,2,1,
task,Set up internet at the new place,,1,1,
task,Transfer utilities,,2,1,
task,Update address everywhere else,,4,1,
section,Moving day,,,,
task,Read the meters,,3,1,
task,Photograph the empty rooms,,4,1,
task,Hand over the keys,,1,1,
`,
  },
];

export interface GalleryTemplate extends Template {
  id: string;
  builtIn: boolean;
}

export const BUILT_INS: GalleryTemplate[] = SOURCES.map((s) => ({
  id: `builtin:${s.id}`,
  name: s.name,
  description: s.description,
  color: s.color,
  builtIn: true,
  rows: rowsFromCsv(s.csv),
}));
