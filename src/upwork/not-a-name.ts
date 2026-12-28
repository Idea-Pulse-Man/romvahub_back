/**
 * Ordinary words that are nobody's name (2026-12-23: a review's "Training" became a person of Anurag's, "Job
 * poster", next to him). A review capitalises them after "working with", "Thanks" or at a sentence's start.
 * Taken from the words of real jobs and reviews. A word that is also a first name stays out of the list
 * ("Grant", "Will", "Major", "Jordan", "Page", "Success", "Junior", "Sunday"): better a wrong word than a lost person.
 */
const WORDS = new Set(
  `abandoned ability able about academy acceptance access accessibility account accounting accounts accurately acrobat act active activity ad adapt
  adaptability add additional additionally admin administer administration administrator administrators admins adoption ads advanced advertising
  advice affiliate after agency agent agents agreement algorithm although amazingly analyse analysis analyst analysts analytics analyze anatomy
  android angular animation animations another answer answers api app appearance applicants application applications apply applying appointment
  appointments appreciate appreciated approach approval approved apps arabic architect architecture are area areas around arrangement article
  articles artifacts artist artists artwork asked assembly assessment asset assets assignment assignments assistance assistant assistants assisted
  association assurance atlas attention attributes attribution audience audio audit audits australia australian author authoring authors automate
  automated automatic automatically automation automations availability available awareness back backend background backup balance bank banking banner
  base based basic batch be beautiful because become before beginning behind being below benefit benefits beta better between big billing blender
  block blockchain blog blogs bluetooth board bonus book booking bookings bookkeeper bookkeeping books bot both bots brand branding brands brazilian
  brief briefly british brochure browser budget budgets bug bugs build builder builders building bulk business businesses buy buyer buyers calendar
  call calling calls campaign campaigns canada canadian candidate candidates capacity capture care career careers caribbean carrier cart casino
  catalog catalogue categories category ceiling celebrate cell cellular center centre ceo certificate certificates certification challenge challenges
  change changes channel channels character characters chart charts chat chatbot chatbots check checking checkout chief child children city class
  classes classic clean cleaning cleanup clearly clinic clinical close clothing cloud coach coaches coaching code coder coding cold collaborate
  collaborating collaborator colleague colleagues collection color colors colour combine come comfortable commercial commission commitment committee
  communicate communicates communicating communications communities community companies compare compensation competitive complete completed completing
  completion complex compliance component components compose comprehensive computer computing concept concepts conditional conditions conference
  confidence confident configuration configure confirm confirmation confirmed connect connected connection connector connectors considerate
  considering consistent console construction consult consultancy consultant consultants consultation consulting contact contacts content contents
  context continuously contract contracting contractor contractors contracts control conversation conversion converts cooperative coordinate
  coordination coordinator copy copywriter copywriting core corporate corporation correct correction cost costs could country course courses courteous
  coverage create created creating creation creations creative creativity creator creators critical cto culture current currently custom customer
  customers customization customs cybersecurity daily dangerous dashboard dashboards data database databases dataset datasets date day days deal deals
  debugging dec decide decision deck dedicated defense definitely deliver deliverable deliverables delivered delivering delivers delivery demand demo
  demonstrate demonstrated dental department deploy deployment description design designed designer designers designing designs desktop despite detail
  detailed details develop developed developer developers developing development device devices devops diagnose diagram different difficult digital
  direct direction director discipline disclose discount discovery discussion display distribution docs doctor doctors document documentation
  documents doing domain done download draft drafter drafting drawing drawings drive driver drop dropshipping drupal duplicate during dutch each
  earlier early earth easily east eastern ebook ecommerce edit editing edition editor editors education educational effective efficient effort efforts
  either electronics email emails embedded emergency employee employees employment emulator enable encourage end energy engagement engine engineer
  engineering engineers enjoy enjoyed enough enquiry ensure enterprise entire entry environment equipment equity especially essay essential establish
  estate estimate estimated etc europe evaluate evaluates evaluation even event events eventually ever everyday everywhere evidence exact exactly
  examples exceeded excel except exceptional exchange execute execution executive exercise existing expansion expect expectation expectations expected
  experienced experiment expert expertise experts explain explained explainer explore expo export extension extensions extra extremely facility facts
  fair fairness familiarity families family fashion fast faster feasibility feature features feb few fiction field fields figure file files fill film
  filter filters final finally finance finances financial find finding fine finish finished firm firmware first fitness fix fixed fixes fixing flag
  flexibility flexible florida flow fluent flyer focus follow following followup food force forecast foreign form formal format formatting forms
  formula formulas forum forward foundation founder founders four framework free freelance freelancers freelancing freight french frequent fresh
  friend friendly friends from front frontend full fully fun function functionality functions funding funnel funnels furthermore future gallery game
  gameplay games gaming gave general generally generate generation generic genuine get getting give giving global go goal goals going goods government
  graph graphic graphics gross ground group groups growth guidance guide guideline guidelines guides guys half handle handled handling handover hands
  hard hardware head headline health healthcare hebrew help helped helpful helping helps high higher hindi hire hired hiring history hold home
  homepage homes honestly hopefully hospital hosting hotel hourly hours house housing how however html huge human hundred icon icons idea ideal
  ideally ideas identify identifying identity illustration illustrations illustrator image images immediate immediately implement implementation
  import important improve improvement improvements include including income incorporate incorrect increase incredible incredibly independent
  indicative individual individuals indonesia indonesian industrial industries industry influence influencer influencers info information informative
  infrastructure initial initially innovation innovations innovative input inquiry insight insights inspection install installation installer instance
  instant instead institute instruction instructor insurance integrate integration integrations integrity intellectual intelligence intelligent
  interaction interactive interest interested interesting interface interior international internet interview interviews introduction inventory
  investment investor investors invoice invoices invoicing ireland issue issues italian item items japanese javascript journal journey just keep key
  keyboard keyword keywords kid kids kind kingdom know knowledge knowledgeable known korean kotlin lab labs landing landscape language languages
  laptop laravel large last late later latin launch law lawyer lawyers layout layouts lead leader leaders leadership leading leads league learn
  learned learning lectures legal lens less lesson lessons let letter letters level liaison library license life lift light like limited line links
  liquid list listed listing listings lists literally little live living loan loans local localization location locations logic logistics logo logos
  logs looks looping lots loved low luckily machine magazine mail main maintain maintenance make maker making manage managed management manager
  managers managing mandatory manual manuals manufacturing many map maps margin market marketer marketing marketplace markets master material
  materials matrix maximum maybe mean meaning means measure mechanical media medical medicine medium meet meeting meetings member members membership
  mental menu merchant message messages messaging method metrics mexico micro middle might migrate migration milestone milestones million mind minds
  minimal minimum minor minute minutes missing mission mistake mistakes mobile mockup mockups mode model modeling modelling models moderation modern
  modification modifications module modules moment money monitoring month monthly months more moreover morning mortgage most motion move movie moving
  multi multilingual multiple museum music must mutual naming narration native natural nature navigation near nearly necessary need needed needs
  negotiable negotiation netherlands network networking networks never new news newsletter newsletters next nice night nine none normally north
  northern note notes notification notifications nov novel now number numbers nutrition objective objectives occasion oct ofcourse offboarding offer
  offers office officer official offshore often ok okay old onboarding once ongoing online only onsite open opening operate operation operations
  operator opinion opportunities opportunity optical optimisation optimization optimize option optional options order orders ordinary organic
  organisation organised organization organizations organized orientation origin original other others otherwise outlook outreach outside outstanding
  over overview own owner owners ownership pacific package packages packaging packing pages paid painting pakistan panel paper parent parents part
  partial participate particularly partner partners partnership partnerships parts party password past patent pattern patterns pay paying pending
  people per perfection perfectly perform performance period permission permissions person personal personally personnel perspective pharmacy
  philippines phone photo photographer photography photos physical physics picture pictures piece pilot pipeline pipelines pitch pizza place plan
  planner planning plans plant plants platform platforms play player playlist playtesting please plugin plugins plus podcast podcasts point points
  policies policy polish polished pool popular portal portfolio portuguese position positions positive possible possibly post postcard poster posters
  posting posts potential powerpoint practical practice practices preferred preliminary premium preparation prepare presentation presentations
  preserve press pressure pretty previous previously price prices pricing primary print printing prior priority private pro proactively probably
  problem problems procedure processes processing procurement produce product production productions productivity products professionalism
  professionally professionals professor profile profiles profit program programme programmer programming programs promoted promotion promotional
  promotions prompt prompting prompts proofreading property proposal proposals proposed protection protocol prototype prototypes prototyping proven
  provide provided provider providers provides public publication publications published publisher publishing purchase push put qualifications
  qualified quality quantity query question questions quickly quite quiz quote quotes radio rate rates rather raw read reader readers reading ready
  real realistic reality realtor realtors reason reasonable reception receptionist recipe recipes recommend recommendation recommendations recommended
  record recording recordings records recruiter recruiters recruiting recruitment red redesign reduce reference references refund regarding regardless
  region regular regularly regulated regulatory related relations relationship relationships relevant reliability reliable remaining remarkable remote
  removal remove rental repair repeat replacement reply report reporting reports repository representative reproduce request requested requests
  require required requirement research researcher reseller residential resolution resource resources respectful responses responsibilities
  responsibility responsible responsive restaurant restaurants result results resume resumes retail retention return returning reusable revenue review
  reviewer reviews revision revisions rewarding rework right rigorous road roadmap robot robotics role roles room rooms round route rules run running
  russian safely safety salary sale sales same sample samples satisfaction satisfied saudi save scale schedule scheduling schematic school schools
  science scientist scientists scrape screen screens screenshots script scripting scripts search season second secondary section sections secure
  security seeking select selection self sell seller sellers selling send senior sense separate series serious server servers service services session
  sessions set setting settings setup seven several share sheet sheets ship shipment shipped shipping shop shopping shops short shortlisted should
  showing sign similar simple simplified simplify simply simulate since singapore single site sites situation six size skill skilled skills skin slide
  slides slow small smart smoothly social society software solar sold solid solution solutions solve some someday something sometimes songs soon sound
  source sourcing south southeast southern space spanish speaker speakers speaking special specialist specialists specially specific specifically
  specification specifications speech speed sport sports spreadsheet spreadsheets staff staffing stage stakeholder stakeholders standard standards
  start started starting startup startups state statement states static station statistics status stay step steps still stock storage store stores
  storyboard storytelling straightforward strategic strategies strategist strategy stream streaming street strengthen stress strong structure
  structured student students studies studio studios study stuff style styles subject submission submit subscription subscriptions subtitles
  subtitling subtle successful successfully such sudden suggest suggestion suggestions suite summary supplement supplements supplied supplier
  suppliers support supporting supportive sure surprisingly survey surveys sustainable swedish switch symbol system systems table tables tag take
  taken takeover takes taking talent talk talks target targeting tasked tax taxes teacher teachers teaching tech technical technician techniques
  technology tell template templates terms test tested tester testers testimonials testing text thai thailand theme themes then therapist therapists
  therapy therefore thinking third thnaks though thought three through throughout ticket tickets time timeline timely timing tips title titles today
  together tomorrow tool tools top topic topics total touch tour tourism toward towards tracker tracking trade trader trading traffic trailer train
  trainee trainer trainers training trainings transaction transcript transcription transcriptions transformation transformer transition translate
  translating translation translations translator translators transparency transport transportation travel treatment trend trends trial tribe
  troubleshoot troubleshooting trucking true truly try trying turkish turn turning tutor tutorial tutorials tutoring twelve twice two type types
  typescript typically typing typography ukraine ukrainian ultimately unable under understand understanding understood unfortunately unit united units
  university unlike until up update updated updates updating upload upon urdu urgent usa usability use used useful user users using usual usually
  utilize valuable value values varied various vendor vendors verification version versions very via video videographer videography videos vietnamese
  view views virtual visibility vision visit visual visuals voice voiceover volume volunteer wait walk walkthrough walkthroughs want wanted wanting
  warehouse watch water way ways web webhook webhooks webinar webinars website websites week weekly weeks weight welcome well wellness west western
  whatever whenever where whether while whitepaper whole wholesale wholesaler why wide willing willingness window windows wireframe wireframes wish
  within without women word words workers workflow workflows workforce working workload works workshop workshops workspace world worldwide worth would
  write writer writers writing written wrong year yearly years yes yesterday yet zero`.split(/\s+/),
);
/** Endings only ordinary words have ("Consultation", "Scholarship"); "Clement" and "Marion" stay people. */
const ENDING = /^.{3,}(?:ations?|itions?|utions?|ctions?|ptions?|(?<!cle)ments|agement|opment|ology|ologies|ability|ibility|ships?|wares?)$/i;
/** A first name that ends the same way. */
const NAMES_LIKE_THEM = new Set(['delaware']);

const ordinary = (word: string) => WORDS.has(word) || (ENDING.test(word) && !NAMES_LIKE_THEM.has(word));

/** "Training", "Support Team": every word an ordinary one, so no person is called that. */
export function notAName(name: string | null | undefined): boolean {
  const list = (name ?? '').toLowerCase().split(/[^\p{L}'’]+/u).filter(Boolean);
  return list.length > 0 && list.every((word) => ordinary(word) || word === 'team');
}
