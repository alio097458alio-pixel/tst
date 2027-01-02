/**
 * KORA LIVE — Cloudflare Worker
 * ---------------------------------------------------------------------------
 * One Worker does four jobs for the site:
 *
 *   GET /api/matches   All matches, all pages, football only, merged from
 *                      RapidAPI + matchora, cached at the edge so every
 *                      visitor shares one upstream fetch.
 *   GET /api/probe     Health-check one stream URL (and report whether the
 *                      CDN sends CORS, which decides if the browser can play
 *                      it directly).
 *   GET /api/stream    Proxy one stream URL, for the CDNs that refuse the
 *                      browser (Referer / User-Agent / no CORS). Rewrites
 *                      m3u8 playlists so segments come back through here too.
 *   GET /api/health    Liveness + config check.
 *
 * The RapidAPI key lives only in an environment variable. It is never sent to
 * a browser.
 *
 * Environment variables (see wrangler.toml / the dashboard):
 *   RAPIDAPI_KEY      secret. Required.
 *   ALLOWED_ORIGINS   comma separated, e.g. "https://korapluslive.online,https://www.korapluslive.online"
 *   STREAM_HOSTS      comma separated host allowlist for /api/stream and /api/probe.
 *                     "*" prefix wildcards allowed: "*.niur.live"
 *   HOT_TTL           seconds page 1 (live + next kickoffs) is cached. Default 180.
 *   FULL_TTL          seconds the full page sweep is cached. Default 21600 (6 h).
 *   MAX_PAGES         hard cap on upstream pages. Default 25.
 *   MAX_SERVERS       max stream servers kept per match. Default 60.
 *   SCHEDULE_DAYS     how many days ahead the matchora schedule is read. Default 6.
 *   SCHEDULE_TTL      seconds one schedule day is cached. Default 900.
 *   MATCHORA_EMBED    embed host for matchora channels. Default https://matchora.st
 *   INCLUDE_UNKNOWN   "1" to keep leagues the filter does not recognise. Default "1".
 */

const RAPID_HOST = 'football-live-streaming-api.p.rapidapi.com';
const RAPID_BASE = 'https://' + RAPID_HOST;
const MATCHORA_BASE = 'https://matchora.st';

const DEFAULT_STREAM_HOSTS = [
  'live.cds78y11d.org',
  'pull.fmp.live',
  'play.lacrima2000.com',
  'pull.niur.live',
  'pull.niues.live',
  'matchora.st',
  'matchora.pro',
];

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* Arabic names                                                        */
/* ------------------------------------------------------------------ */
/*
 * AR_TEAM / AR_LEAGUE come from two real sources, not from guessing:
 *   - a hand-checked list of Arabic and regional clubs and competitions
 *   - the Arabic labels of the same clubs on Wikidata, accepted only when the
 *     matched item's English label agrees with the name we looked up
 * Names outside both are transliterated letter by letter so the card still
 * reads as Arabic; the original Latin name stays available in the tooltip.
 */
const AR_TEAM = {"ac milan":"ميلان","afc bournemouth":"نادي بورنموث","afc telford united":"تيلفورد يونايتد","aj auxerre":"نادي أوكسير","as monaco fc":"نادي موناكو","as roma":"روما","aberdeen":"نادي أبردين","aberystwyth town":"نادي آبريستويث تاون","afan lido":"نادي أفان ليدو","ajman":"نادي عجمان","ajman club":"نادي عجمان","al ain":"العين","al ain uae":"نادي العين","al bidda":"محطة البدع","al bidda sc":"نادي البدع","al dhafra":"نادي الظفرة","al dhafra fc":"نادي الظفرة","al dhaid":"نادي الذيد","al faisaly":"الفيصلي","al jazira":"نادي الجزيرة","al mesaimeer club":"نادي مسيمير","al nasr":"نادي النصر الكويتي","al qadisiyah fc":"القادسية","al qadsiah":"القادسية","al riyadh":"الرياض","al shabab":"الشباب السعودي","al wahda":"نادي الوحدة الإماراتي","al wasl":"الوصل","al ain fc":"نادي العين السعودي","al diriyah":"نادي الدرعية","al ittihad bhr":"نادي الاتحاد الليبي","al khaleej":"الخليج","albacete":"نادي ألباسيتي","alcorcon":"نادي ألكوركون","aldershot":"نادي ألدرشوت تاون","alfreton town":"الفرتون تاون","alloa athletic":"نادي ألوا أثليتيك","almeria":"المرية","altrincham":"نادي ألترينتشام","amal tiznit":"أمل تزنيت","angers":"نادي أنجيه","angers sco":"نادي أنجيه","annecy":"آنسي","anorthosis famagusta":"أنورثوسيس فاماغوستا","anorthosis famagusta fc":"أنورثوسيس فاماغوستا","arbroath":"نادي اربوراث","arsenal":"آرسنال","ashton united":"أشتون يونايتد","aston villa":"أستون فيلا","atalanta":"أتالانتا","athletic bilbao":"أتلتيك بلباو","atletico madrid":"أتلتيكو مدريد","auxerre":"نادي أوكسير","aveley":"نادي أفيلي","ayr united":"نادي آير يونايتد","bg pathum united":"نادي باثوم يونايتد","bala town f c":"نادي بالا تاون","ballymena united fc":"نادي بيليمينا يونايتد","bangor fc":"نادي بانغور","barcelona":"برشلونة","bari":"باري","barrow":"بارو","basingstoke town":"بيسنغستوك تاون","bath city":"نادي باث سيتي","becamex ho chi minh city":"نادي بيكامكس بين دونغ","bedford town":"بدفورد تاون","berkhamsted town":"بركهامستد تاون","berwick rangers":"بيرويك راينجرز","billericay town":"بيليريكاي تاون","bishop s stortford":"بيشوب ستورتفورد","bo ness united":"بونيس يونايتد","bognor regis town":"بوغنور ريجيس تاون","bologna":"بولونيا","bologna f c 1909":"نادي بولونيا 1909","boreham wood":"بوريهام وود إف سي","boston united":"نادي بوسطن يونايتد","bournemouth":"بورنموث","bracknell town":"براكنل تاون","bradford park avenue":"نادي برادفورد بارك أفنيو","braga":"براقرة","braintree town":"برينتري تاون","brechin city":"نادي بريتشين سيتي","brentford":"برينتفورد","brentwood town":"برينتوود تاون","brighton and hove albion":"برايتون أند هوف ألبيون","brisbane roar":"نادي بريزبان رور","bristol rovers":"نادي بريستول روفيرز","bromsgrove sporting fc":"برومسغروف سبورتينغ","burgos":"برغش","burgos cf":"نادي بورغوس","burton albion":"نادي بيرتن ألبيون","bury town":"بري تاون","buxton fc":"نادي باكستون","ce europa":"نادي أوروبا","codm meknes":"النادي المكناسي","cagliari":"نادي كلياري","carlisle united":"نادي كارلايل يونايتد","carmarthen":"كارمارثن","carshalton athletic fc":"كارشالتون أثلتيك","celta vigo":"سيلتا فيغو","celtic":"سلتيك","ceuta":"سبتة","chatham town":"تشاثام تاون","chelmsford city":"نادي تشيلمسفورد","chelsea":"تشيلسي","chertsey town":"تشيرتسي تاون","chesham united":"تشيشام يونايتد","cheshunt":"نادي تشيشونت","chippenham town":"تشبنهام تاون","chorley fc":"نادي تشورلي","cittadella":"سيتاديلا","clermont foot":"كليرمون فوت 63","clermont foot 63":"كليرمون فوت 63","clyde":"نادي كلايد","clydebank fc":"نادي كلايدبانك","coleraine":"كوليرين","como":"نادي كومو","cong an ho chi minh city":"نادي هوشي منه سيتي","cosenza":"كوسينزا كالشيو","coventry city":"كوفنتري سيتي","cowdenbeath":"نادي كاودينبيث لكرة القدم","cray wanderers":"كراي واندررز","crotone":"نادي كروتوني","crusaders":"نادي كروسيدرز","crystal palace":"كريستال بالاس","cadiz":"قادس","cordoba":"قرطبة","darlington":"دارلينغتون","dartford":"نادي دارتفورد","deportivo alaves":"ديبورتيفو ألافيس","deportivo fabril":"ديبورتيفو فابريل","deportivo de a coruna":"ديبورتيفو لاكورونيا","dijon":"نادي ديجون","dorking":"دوركينج واندررز","dover athletic":"نادي دوفر أتليتيك","doxa katokopias":"دوكسا كاتوكوبياس","dulwich hamlet":"دولويتش هاملت","dumbarton":"نادي دمبرتون","dundee":"نادي دندي","dundee fc":"نادي دندي","dundee united":"دندي يونايتد","dundee united fc":"دندي يونايتد","dunfermline athletic":"دونفرملين أثلتيك","es troyes ac":"نادي تروا","east fife":"نادي إيست فيف","east stirlingshire":"نادي ستيرلينغشير الشرقية","eastbourne borough":"إيستبورن بوروه","eastleigh":"نادي إيستلي","ebbsfleet united":"إبسفليت يونايتد","eibar":"نادي إيبار","elche":"نادي إلتشي","elgin city":"إلغين سيتي","emirates club":"نادي الإمارات","enfield town":"إنفيلد تاون","espanyol":"إسبانيول","estac troyes":"نادي تروا","everton":"إيفرتون","exeter city":"إكستر سيتي","fc 105 libreville":"نادي ليبرفيل","fc andorra":"نادي أندورا","fc nantes":"نادي نانت","fc united of manchester":"نادي اتحاد مانشستر","falkirk":"نادي فالكيرك","farnborough town":"نادي فارنبوروه","faversham town":"فايفرشام تاون","fiorentina":"فيورنتينا","foggia":"نادي فوجيا","folkestone":"فولكستون","forest green rovers":"فوريست غرين","forfar athletic fc":"فورفار أثلتيك","forli":"نادي فورلي","forte virtus":"نادي جلف","frome town":"فروم تاون","frosinone":"نادي فروزينوني","fulham":"فولهام","fursan hispania fc":"نادي فرسان هسبانيا","gainsborough trinity":"جينزبورو ترينيتي","gala fairydean":"غالا فيريدين","gateshead":"نادي غيتزهد","genoa":"جنوى","getafe":"خيتافي","getafe cf":"نادي خيتافي","gil vicente":"نادي جل فيسنتي","gillingham":"نادي غيلينغهام","gimnastic":"خيمناستيك طركونة","girona":"جيرونا","gloucester city":"نادي غلوستر سيتي","gosport borough":"جوسبورت بورو","granada":"غرناطة","greenock morton":"نادي غرينوك مورتون","grenoble":"غرونوبل","grosseto":"غروسيتو","gubbio":"ايه إس جوبيو 1910","guingamp":"نادي غانغون","guiseley":"نادي جيزيلي","halesowen town":"هيلزأوين تاون","halifax town":"نادي هاليفاكس تاون","hamilton academical f c":"هاميلتون أكاديميكال","hapoel ramat gan":"هبوعيل رمات غان جفعاتايم","harrogate town":"نادي هاروجيت تاون","hartlepool united":"نادي هارتلبول يونايتد","hassania agadir":"نادي حسنية أكادير","hastings united":"هيستينغز يونايتد","heart of midlothian f c":"هارت أوف ميدلوثيان","hednesford town":"نادي هدنسفورد تاون","hemel hempstead town":"هيميل هيمبستيد تاون","hereford united":"نادي هيرفورد","hibernian":"نادي هيبرنيان","ho chi minh city":"مدينة هو تشي منه","horsham":"هورشام","hull city":"هال سيتي","hercules":"هيركوليز","ir tanger":"نادي اتحاد طنجة","ibiza":"إيبيزا","ilkeston town":"إيكستون تاون","inter milan":"إنتر ميلان","inter u19":"أكاديمية إنتر للنخبة","ipswich town":"إيبسويتش تاون","juventus f c":"يوفنتوس نيكست جين","juventus u23":"يوفنتوس نيكست جين","kelty hearts":"كيلتي هارتز","kettering town":"نادي كيترينغ تاون","kidderminster harriers":"نادي كيدرمينستر هاريرز لكرة القدم","kilmarnock":"نادي كيلمارنوك","kilmarnock f c":"نادي كيلمارنوك","lancaster city":"لانكستر سيتي","las palmas":"لاس بالماس","latina":"لاتينا كالتشيو","lazio":"لاتسيو","le havre":"نادي لوهافر","le havre ac":"نادي لوهافر","le mans":"نادي لومان","leamington":"نادي ليمنجتون","lecce":"نادي ليتشي","lecco":"نادي ليكو","leganes":"ليغانيس","leiston fc":"نادي ليستون","leixoes":"نادي ليتشويس","lens":"لانس","levante":"نادي ليفانتي","lille":"ليل","linfield fc":"نادي لينفيلد","linlithgow rose":"لينليثغو روز","liverpool":"ليفربول","livingston f c":"نادي ليفينغستون لكرة القدم","livorno":"لِفُرنة","llanelli town afc":"نادي سانت إيلي تاون","lossiemouth":"نادي لويزيموث","loughborough university":"نادي جامعة لوفبرا","lusail sc":"نادي لوسيل","luton town":"نادي لوتون تاون","mc alger":"المولودية الجزائرية","maccabi netanya":"مكابي نتانيا","macclesfield town":"ماكليسفيلد تاون","maidenhead united":"ميدنهد يونايتد","maidstone united":"ميدستون يونايتد","mallorca":"مايوركا","manchester city":"مانشستر سيتي","mansfield town":"نادي مانسفيلد تاون","marseille":"مارسيليا","masfout":"نادي مصفوت","mirandes":"نادي ميرانديس","moghreb tetouan":"نادي المغرب التطواني","mold alexandra":"مولد ألكسندرا","monaco":"موناكو","moneyfields":"ماني فيلدز","monopoli":"منوبلي","montpellier hsc":"نادي مونبلييه","montrose":"مونتروز","monza":"نادي مونزا","morecambe":"نادي موركامب","mossley":"نادي موسلي","motherwell":"نادي ماذرويل","motherwell f c":"نادي ماذرويل","musselburgh athletic":"موسيلبيرج أثليتيك","malaga":"مالقة","nagasaki":"ناغاساكي، ناغاساكي","nantes":"نانت","napoli":"نابولي","newcastle jets":"نيوكاسل يونايتد جتس","newcastle united":"نيوكاسل","nice":"نيس","northampton":"نادي نورثامبتون تاون","northampton town":"نادي نورثامبتون تاون","nottingham forest":"نوتنغهام فورست","novara":"نادي نوفارا","nuneaton borough":"نونيتون بورو","ogc nice":"نادي نيس","odisha fc":"نادي أوديشا","olympique dcheira":"نادي أولمبيك الدشيرة","olympique lyonnais":"أولمبيك ليون","olympique de marseille":"أولمبيك مرسيليا","osasuna":"أوساسونا","oxford city":"أكسفورد سيتي","pafos":"نادي بافوس","paris fc":"باريس إف سي","parma":"نادي بارما","partick thistle fc":"نادي بارتيك ثيسل","pau":"بو","pergolettese":"نادي بيرغوليتزي 1932","perth glory":"نادي برث غلوري","pescara":"نادي بيسكارا","peterborough sports":"نادي بيتربورو الرياضي","peterhead":"نادي بيترهيد","pineto":"بينيتو","plymouth argyle":"نادي بليموث أرجايل","pontevedra":"بونتيفيدرا","poole town":"نادي بول تاون","portadown":"بورتاداون","porthmadog":"نادي بورثمادوغ","queen of south":"كوين أوف ساوث","queen s park":"نادي كوينز بارك","rcd espanyol":"إسبانيول","racing de santander":"راسينغ سانتاندير","radcliffe borough":"نادي رادكليف","raith rovers":"ريث روفرز","ramsgate":"رامزغيت","rangers":"رينجرز","rangers f c":"نادي رينجرز","ratchaburi fc":"نادي راتشابوري ميتر فول","ravenna":"ربنة","rayo majadahonda":"رايو ماخاداهوندا","rayo vallecano":"رايو فايكانو","real betis":"ريال بيتيس","real madrid":"ريال مدريد","real madrid castilla":"ريال مدريد كاستيا","real oviedo":"ريال أوفييدو","real sociedad":"ريال سوسيداد","real sociedad b":"ريال سوسيداد ب","real valladolid":"ريال بلد الوليد","red star":"نادي النجم الأحمر سانت أوين","reggiana":"نادي ريجيانا 1919","renaissance zemamra":"نادي نهضة الزمامرة","rio ave":"نادي ريو أفي","rodez":"نادي روديز","roma":"روما","ross county f c":"نادي روس كاونتي","rushall olympic":"روشال اولمبيك","sd eibar":"نادي إيبار","shb da nang":"نادي إس إتش بي دا نانغ","saint johnstone":"سانت جونستون","saint etienne":"نادي سانت إتيان","salernitana":"ساليرنيتانا","salisbury city":"نادي سالزبري سيتي","sambenedettese":"ايه إس دي سامبينديتيس كالتشيو","santa clara":"سانتا كلارا","sassuolo":"ساسولو","savoia":"سافوية 1908","savoia 1908":"سافوية 1908","scarborough":"نادي سكاربورو","scunthorpe united":"سكونثورب يونايتد","selangor":"نادي سلاغور","sevilla":"إشبيلية","sevilla fc":"نادي إشبيلية للسيدات","shabab al ahli dubai":"نادي شباب الأهلي","slough town":"نادي سلاو تاون","sochaux":"نادي سوشو","song lam nghe an":"نادي سونغ لام نغي أن","south shields":"نادي ساوث شيلدز","southend united":"نادي ساوثيند يونايتد","southern district":"المنطقة الجنوبية","southport fc":"نادي ساوثبورت","spalding united":"سبالدينغ يونايتد","spennymoor town":"سبنيمور تاون","spezia":"نادي سبيتزيا","spezia calcio":"نادي سبيتزيا","sporting":"ريال سبورتينغ خيخون","sporting cp":"سبورتينغ لشبونة","sporting de gijon":"ريال سبورتينغ خيخون","st albans city":"سانت ألبانز سيتي","st johnstone f c":"سانت جونستون","stade brestois":"نادي بريست","stade malien":"الملعب المالي","stade marocain du rabat":"سطاد المغربي","stafford rangers":"ستافورد رينجرز","stenhousemuir":"نادي ستنهاوسموير","stirling albion":"نادي ستيرلينغ ألبيون","stockport county":"ستوكبورت كونتي","stourbridge":"نادي ستوربريدج","stranraer":"نادي سترنرير","strasbourg":"نادي ستراسبورغ","stratford town":"ستراتفورد تاون","sunderland":"سندرلاند","sutton united":"ساتون يونايتد","swansea university":"جامعة سوانسي","swedru all blacks":"أول بلاكس","sydney fc":"سيدني إف سي","tamworth":"نادي تاموورث","taunton town":"نادي تاونتون تاون","tenerife":"تنريفه","terengganu":"نادي ترغكانو","the cong viettel":"نادي فيتيل","tonbridge angels":"تونبريدج إنجلز","torino":"تورينو","torquay united":"نادي توركي يونايتد","torres":"سسارة توريس","tottenham hotspur":"توتنهام","toulouse":"نادي تولوز","toulouse fc":"نادي تولوز","trento":"ترينتو","treviso":"نادي تريفيزو","troyes":"نادي تروا","truro city":"ترورو سيتي","u s salernitana":"ساليرنيتانا","ud logrones":"يونيون ديبورتيفا لوغرينييس","us sassuolo":"نادي ساسولو","usl dunkerque":"نادي دونكيرك","usm alger":"اتحاد الجزائر","udinese":"أودينيزي","unionistas de salamanca":"يونيونيستاس دي سالامانكا","valencia":"فالنسيا","valencia cf":"نادي فالنسيا","venezia":"نادي فينيتسيا","villarreal":"فياريال","villarreal cf":"نادي فياريال","vis pesaro":"فيس بيزارو 1898","vizela":"فيزيلا","walton hersham":"والتون وهرشام","wealdstone":"نادي ويلدستون لكرة القدم","welling united":"ويلينج يونايتد","wellington phoenix":"نادي ويلينغتون فينيكس","west auckland town":"وست أوكلاند تاون","weston super mare":"وستون سوبرمير","whitby town":"ويتبي تاون","whitehawk":"نادي وايتهوك لكرة القدم","whyteleafe":"نادي ويتليف","widad temara":"نادي وداد تمارة","woking":"نادي وكينغ","worcester city":"نادي ووستر سيتي","workington":"نادي ووركينغتون","worksop town":"وركشوب تاون","worthing":"نادي وورثينغ","yacoub el mansour":"نادي اتحاد يعقوب المنصور","yadanarbon fc":"نادي ياداناربون","yeovil town":"يوفل تاون","leek town":"ليك تاون","lewes":"نادي ليويس","cypriot first division":"الدوري القبرصي الدرجة الأولى","cypriot second division":"الدوري القبرصي الدرجة الثانية","english football league one":"الدوري الإنجليزي الدرجة الأولى","english football league two":"الدوري الإنجليزي الدرجة الثانية","english premier league":"الدوري الإنجليزي الممتاز","french ligue 1":"الدوري الفرنسي الدرجة الأولى","indian football league":"الدوري الهندي للمحترفين","malaysian super league":"دوري السوبر الماليزي","premier league":"الدوري الإنجليزي الممتاز","saudi premier league":"الدوري السعودي الممتاز 1999–2000","saudi pro league":"دوري روشن السعودي","saudi professional league":"دوري روشن السعودي","scottish championship":"البطولة الإسكتلندية","scottish league one":"الدوري الإسكتلندي الدرجة الثانية","scottish league two":"الدوري الإسكتلندي الدرجة الثالثة","scottish premier league":"الدوري الاسكتلندي الممتاز","taca de portugal":"كأس البرتغال","uae league":"كأس رابطة المحترفين الإماراتية","uae pro league":"الدوري الإماراتي","efl championship":"دوري البطولة الإنجليزية","championship":"دوري البطولة الإنجليزية","fa cup":"كأس إنجلترا","carabao cup":"كأس الرابطة الإنجليزية","league cup":"كأس الرابطة الإنجليزية","egypt premier league":"الدوري المصري الممتاز","egyptian premier league":"الدوري المصري الممتاز","egypt cup":"كأس مصر","egypt second division":"دوري الدرجة الثانية المصري","iraq stars league":"دوري نجوم العراق","iraqi premier league":"دوري نجوم العراق","iraq fa cup":"كأس العراق","saudi king cup":"كأس خادم الحرمين الشريفين","king cup":"كأس خادم الحرمين الشريفين","saudi super cup":"كأس السوبر السعودي","ksa pr":"الدوري السعودي","irq d1":"الدوري العراقي","iraq d1":"الدوري العراقي","la liga":"الدوري الإسباني","laliga":"الدوري الإسباني","copa del rey":"كأس ملك إسبانيا","segunda division":"دوري الدرجة الثانية الإسباني","serie a":"الدوري الإيطالي","serie b":"دوري الدرجة الثانية الإيطالي","coppa italia":"كأس إيطاليا","bundesliga":"الدوري الألماني","2 bundesliga":"دوري الدرجة الثانية الألماني","dfb pokal":"كأس ألمانيا","ligue 1":"الدوري الفرنسي","ligue 2":"دوري الدرجة الثانية الفرنسي","coupe de france":"كأس فرنسا","champions league":"دوري أبطال أوروبا","uefa champions league":"دوري أبطال أوروبا","europa league":"الدوري الأوروبي","uefa europa league":"الدوري الأوروبي","conference league":"دوري المؤتمر الأوروبي","uefa europa conference league":"دوري المؤتمر الأوروبي","uefa super cup":"كأس السوبر الأوروبي","nations league":"دوري الأمم الأوروبية","world cup":"كأس العالم","fifa world cup":"كأس العالم","club world cup":"كأس العالم للأندية","africa cup of nations":"كأس أمم أفريقيا","afcon":"كأس أمم أفريقيا","caf champions league":"دوري أبطال أفريقيا","caf confederation cup":"كأس الكونفدرالية الأفريقية","afc champions league":"دوري أبطال آسيا","afc asian cup":"كأس آسيا","arab cup":"كأس العرب","gulf cup":"كأس الخليج","eredivisie":"الدوري الهولندي","primeira liga":"الدوري البرتغالي","liga portugal":"الدوري البرتغالي","super lig":"الدوري التركي","scottish premiership":"الدوري الاسكتلندي","russian premier league":"الدوري الروسي","ukrainian premier league":"الدوري الأوكراني","belgian pro league":"الدوري البلجيكي","swiss super league":"الدوري السويسري","austrian bundesliga":"الدوري النمساوي","greek super league":"الدوري اليوناني","danish superliga":"الدوري الدنماركي","allsvenskan":"الدوري السويدي","eliteserien":"الدوري النرويجي","botola pro":"الدوري المغربي","botola":"الدوري المغربي","ligue 1 algerie":"الدوري الجزائري","algerian ligue 1":"الدوري الجزائري","tunisian ligue 1":"الدوري التونسي","ligue 1 tunisia":"الدوري التونسي","arabian gulf league":"الدوري الإماراتي","qatar stars league":"دوري نجوم قطر","kuwait premier league":"الدوري الكويتي","jordanian pro league":"الدوري الأردني","lebanese premier league":"الدوري اللبناني","syrian premier league":"الدوري السوري","omani league":"الدوري العماني","oman professional league":"الدوري العماني","bahraini premier league":"الدوري البحريني","yemeni league":"الدوري اليمني","libyan premier league":"الدوري الليبي","sudanese premier league":"الدوري السوداني","portuguese cup":"كأس البرتغال","ethiopian higher league":"دوري إثيوبيا","ethiopia higher league":"دوري إثيوبيا","mls":"الدوري الأمريكي","liga mx":"الدوري المكسيكي","brasileirao":"الدوري البرازيلي","argentine primera":"الدوري الأرجنتيني","j1 league":"الدوري الياباني","k league":"الدوري الكوري","chinese super league":"الدوري الصيني","a league":"الدوري الأسترالي","al ahly":"الأهلي","ahly":"الأهلي","zamalek":"الزمالك","pyramids":"بيراميدز","pyramids fc":"بيراميدز","ismaily":"الإسماعيلي","al masry":"المصري","enppi":"إنبي","smouha":"سموحة","el gouna":"الجونة","future fc":"مودرن سبورت","modern sport":"مودرن سبورت","modern future":"مودرن سبورت","ceramica cleopatra":"سيراميكا كليوباترا","al ittihad alexandria":"الاتحاد السكندري","ittihad alexandria":"الاتحاد السكندري","al mokawloon":"المقاولون العرب","arab contractors":"المقاولون العرب","ghazl el mahalla":"غزل المحلة","el mahalla":"غزل المحلة","pharco":"فاركو","national bank":"البنك الأهلي","national bank of egypt":"البنك الأهلي","tala ea el gaish":"طلائع الجيش","el gaish":"طلائع الجيش","zed fc":"زد","zed":"زد","baladiyat el mahalla":"بلدية المحلة","al dakhleya":"الداخلية","dakhleya":"الداخلية","aswan":"أسوان","el entag el harby":"الإنتاج الحربي","al nassr":"النصر السعودي","al hilal":"الهلال السعودي","al ittihad":"الاتحاد السعودي","al ahli saudi":"الأهلي السعودي","al ahli sc":"الأهلي السعودي","al ettifaq":"الاتفاق","al taawoun":"التعاون","al fateh":"الفتح","al fayha":"الفيحاء","al wehda":"الوحدة السعودي","al tai":"الطائي","al raed":"الرائد","al hazm":"الحزم","al hazem":"الحزم","al okhdood":"الأخدود","al kholood":"الخلود","damac":"ضمك","dhamk":"ضمك","al orobah":"العروبة","al najma":"النجمة","al jabalain":"الجبلين","al jabalain fc":"الجبلين","al shorta":"الشرطة العراقي","al zawraa":"الزوراء","al quwa al jawiya":"القوة الجوية","al talaba":"الطلبة","erbil":"أربيل","duhok":"دهوك","mosul fc":"الموصل","al naft":"النفط","naft al wasat":"نفط الوسط","al minaa":"الميناء","karbala":"كربلاء","karbala a":"كربلاء","karbalaa":"كربلاء","naft missan":"نفط ميسان","al karkh":"الكرخ","zakho sc":"زاخو","zakho":"زاخو","dogra fc":"دوغرا","doqarah fc":"دوغرا","al ramtha sc":"الرمثا","ramtha sc":"الرمثا","sohar sc":"صحار","saham":"صحم","sur club oma":"صور","dhofar club":"ظفار","manchester united":"مانشستر يونايتد","man united":"مانشستر يونايتد","man utd":"مانشستر يونايتد","man city":"مانشستر سيتي","tottenham":"توتنهام","newcastle":"نيوكاسل","brighton":"برايتون","west ham":"وست هام","wolves":"وولفرهامبتون","wolverhampton":"وولفرهامبتون","leicester city":"ليستر سيتي","leicester":"ليستر سيتي","southampton":"ساوثهامبتون","ipswich":"إيبسويتش تاون","leeds united":"ليدز يونايتد","leeds":"ليدز يونايتد","burnley":"بيرنلي","norwich city":"نورويتش سيتي","watford":"واتفورد","middlesbrough":"ميدلزبره","athletic club":"أتلتيك بلباو","alaves":"ألافيس","valladolid":"بلد الوليد","bayern munich":"بايرن ميونخ","bayern":"بايرن ميونخ","borussia dortmund":"بوروسيا دورتموند","dortmund":"بوروسيا دورتموند","rb leipzig":"لايبزيغ","bayer leverkusen":"باير ليفركوزن","leverkusen":"باير ليفركوزن","eintracht frankfurt":"آينتراخت فرانكفورت","frankfurt":"آينتراخت فرانكفورت","stuttgart":"شتوتغارت","wolfsburg":"فولفسبورغ","borussia monchengladbach":"بوروسيا مونشنغلادباخ","werder bremen":"فيردر بريمن","freiburg":"فرايبورغ","hoffenheim":"هوفنهايم","union berlin":"يونيون برلين","mainz":"ماينز","augsburg":"أوغسبورغ","juventus":"يوفنتوس","inter":"إنتر ميلان","milan":"ميلان","sampdoria":"سامبدوريا","psg":"باريس سان جيرمان","paris saint germain":"باريس سان جيرمان","lyon":"ليون","rennes":"رين","benfica":"بنفيكا","porto":"بورتو","sporting lisbon":"سبورتينغ لشبونة","fc felgueiras":"فيغيراس","cf estrela amadora sad":"إستريلا أمادورا","estrela amadora":"إستريلا أمادورا","ajax":"أياكس","psv":"آيندهوفن","psv eindhoven":"آيندهوفن","feyenoord":"فينورد","galatasaray":"غلطة سراي","fenerbahce":"فنربخشة","besiktas":"بشكتاش","trabzonspor":"طرابزون سبور","shabab al ahli":"شباب الأهلي","al sadd":"السد","al duhail":"الدحيل","al rayyan":"الريان","al arabi":"العربي القطري","qatar sc":"قطر","umm salal":"أم صلال","al kuwait":"الكويت","al qadsia":"القادسية الكويتي","kuwait sc":"الكويت","al wehdat":"الوحدات","al faisaly jordan":"الفيصلي الأردني","esperance":"الترجي","esperance de tunis":"الترجي التونسي","wydad casablanca":"الوداد البيضاوي","wydad":"الوداد البيضاوي","raja casablanca":"الرجاء البيضاوي","raja":"الرجاء البيضاوي","mcalgiers":"المولودية الجزائرية","cr belouizdad":"شباب بلوزداد","etoile du sahel":"النجم الساحلي","cs sfaxien":"النادي الصفاقسي","club africain":"النادي الأفريقي","al merrikh":"المريخ","al hilal omdurman":"الهلال السوداني","tp mazembe":"تي بي مازيمبي","mamelodi sundowns":"صن داونز","kaizer chiefs":"كايزر تشيفز","inter miami":"إنتر ميامي","la galaxy":"لوس أنجلوس غالاكسي","lafc":"لوس أنجلوس","club america":"أمريكا","chivas":"تشيفاس","tigres":"تيغريس","monterrey":"مونتيري","flamengo":"فلامنغو","palmeiras":"بالميراس","santos":"سانتوس","corinthians":"كورينثيانز","boca juniors":"بوكا جونيورز","river plate":"ريفر بليت","bishoftu ketema":"بيشوفتو كيميما","yirga chefe bunna":"يرغا شيفي بونا","shashemene city fc":"شاشيميني سيتي","dire dawa kenema fc":"ديري داوا كينيما"};
const AR_LEAGUE = {"english premier league":"الدوري الإنجليزي الممتاز","premier league":"الدوري الإنجليزي الممتاز","efl championship":"دوري البطولة الإنجليزية","championship":"دوري البطولة الإنجليزية","fa cup":"كأس إنجلترا","carabao cup":"كأس الرابطة الإنجليزية","league cup":"كأس الرابطة الإنجليزية","egypt premier league":"الدوري المصري الممتاز","egyptian premier league":"الدوري المصري الممتاز","egypt cup":"كأس مصر","egypt second division":"دوري الدرجة الثانية المصري","iraq stars league":"دوري نجوم العراق","iraqi premier league":"دوري نجوم العراق","iraq fa cup":"كأس العراق","saudi pro league":"الدوري السعودي للمحترفين","saudi professional league":"الدوري السعودي للمحترفين","saudi king cup":"كأس خادم الحرمين الشريفين","king cup":"كأس خادم الحرمين الشريفين","saudi super cup":"كأس السوبر السعودي","ksa pr":"الدوري السعودي للمحترفين","irq d1":"الدوري العراقي","iraq d1":"الدوري العراقي","la liga":"الدوري الإسباني","laliga":"الدوري الإسباني","copa del rey":"كأس ملك إسبانيا","segunda division":"دوري الدرجة الثانية الإسباني","serie a":"الدوري الإيطالي","serie b":"دوري الدرجة الثانية الإيطالي","bundesliga":"الدوري الألماني","2 bundesliga":"دوري الدرجة الثانية الألماني","ligue 1":"الدوري الفرنسي","ligue 2":"دوري الدرجة الثانية الفرنسي","champions league":"دوري أبطال أوروبا","uefa champions league":"دوري أبطال أوروبا","europa league":"الدوري الأوروبي","uefa europa league":"الدوري الأوروبي","conference league":"دوري المؤتمر الأوروبي","uefa europa conference league":"دوري المؤتمر الأوروبي","uefa super cup":"كأس السوبر الأوروبي","nations league":"دوري الأمم الأوروبية","world cup":"كأس العالم","fifa world cup":"كأس العالم","club world cup":"كأس العالم للأندية","africa cup of nations":"كأس أمم أفريقيا","caf champions league":"دوري أبطال أفريقيا","caf confederation cup":"كأس الكونفدرالية الأفريقية","afc champions league":"دوري أبطال آسيا","afc asian cup":"كأس آسيا","arab cup":"كأس العرب","gulf cup":"كأس الخليج","eredivisie":"الدوري الهولندي","primeira liga":"الدوري البرتغالي","liga portugal":"الدوري البرتغالي","scottish premiership":"الدوري الإسكتلندي الممتاز","russian premier league":"الدوري الروسي","ukrainian premier league":"الدوري الأوكراني","belgian pro league":"الدوري البلجيكي","swiss super league":"الدوري السويسري","austrian bundesliga":"الدوري النمساوي","greek super league":"الدوري اليوناني","danish superliga":"الدوري الدنماركي","eliteserien":"الدوري النرويجي","botola pro":"الدوري المغربي","botola":"الدوري المغربي","ligue 1 algerie":"الدوري الجزائري","algerian ligue 1":"الدوري الجزائري","tunisian ligue 1":"الدوري التونسي","ligue 1 tunisia":"الدوري التونسي","uae pro league":"الدوري الإماراتي للمحترفين","arabian gulf league":"الدوري الإماراتي","qatar stars league":"دوري نجوم قطر","kuwait premier league":"الدوري الكويتي","jordanian pro league":"الدوري الأردني","lebanese premier league":"الدوري اللبناني","syrian premier league":"الدوري السوري","omani league":"الدوري العماني","oman professional league":"الدوري العماني","bahraini premier league":"الدوري البحريني","yemeni league":"الدوري اليمني","libyan premier league":"الدوري الليبي","sudanese premier league":"الدوري السوداني","portuguese cup":"كأس البرتغال","ethiopian higher league":"دوري إثيوبيا","ethiopia higher league":"دوري إثيوبيا","mls":"الدوري الأمريكي","liga mx":"الدوري المكسيكي","argentine primera":"الدوري الأرجنتيني","j1 league":"الدوري الياباني","k league":"الدوري الكوري","chinese super league":"الدوري الصيني","a league":"الدوري الأسترالي","sco pr":"الدوري الإسكتلندي الممتاز","ita ythl":"الدوري الإيطالي للشباب","aus d1":"الدوري الأسترالي","jb1":"دوري ماليزيا","hk prl":"الدوري الهونغ كونغي الممتاز","mya d1":"الدوري الميانماري","ind sl":"الدوري الهندي الممتاز","por d1":"الدوري البرتغالي","fra d1":"الدوري الفرنسي","bfl 2":"دوري الدرجة الثانية","qsl 3":"دوري قطر — الدرجة الثالثة","j1":"الدوري الياباني","vietnam national cup":"كأس فيتنام","vie cup":"كأس فيتنام","thailand league 1":"الدوري التايلاندي","malaysian super league":"الدوري الماليزي","israel premier league":"الدوري الإسرائيلي","israel youth cup":"كأس إسرائيل للشباب","cypriot first division":"الدوري القبرصي الأول","cypriot second division":"الدوري القبرصي الثاني","morocco botola 2":"دوري المغرب — الدرجة الثانية","bahrain division 2":"دوري البحرين — الدرجة الثانية","qatar league 2":"دوري قطر — الدرجة الثانية","uae league":"الدوري الإماراتي","uae first division league":"دوري الإمارات — الدرجة الأولى","united arab emirates adnoc pro league":"دوري أدنوك الإماراتي للمحترفين","united arab emirates division 2 group a":"دوري الإمارات — الدرجة الثانية","saudi arabian pro league":"الدوري السعودي للمحترفين","saudi premier league":"الدوري السعودي","portuguese primeira liga":"الدوري البرتغالي الممتاز","portuguese ligapro":"الدوري البرتغالي — الدرجة الثانية","portugal liga 3":"الدوري البرتغالي — الدرجة الثالثة","taca de portugal":"كأس البرتغال","ghana division 1":"دوري غانا — الدرجة الأولى","ghanaian premier league":"الدوري الغاني الممتاز","tanzania ligi kuu bara":"الدوري التنزاني الممتاز","cameroon elite one":"الدوري الكاميروني الممتاز","gabon championnat d1":"الدوري الغابوني","mali premiere division":"الدوري المالي","togolese premier division":"الدوري التوغولي","ivory coast premier division":"الدوري الإيفواري","international club friendly":"مباراة ودية دولية","hainan football city league":"دوري مدينة هاينان","welsh cymru championship":"دوري ويلز — الدرجة الثانية","english national league":"الدوري الإنجليزي — الدرجة الخامسة","english conference south division":"دوري المؤتمر الإنجليزي الجنوبي","english conference north division":"دوري المؤتمر الإنجليزي الشمالي","english northern league division one":"دوري الشمال الإنجليزي — الدرجة الأولى","english southern league central division":"دوري الجنوب الإنجليزي — القسم المركزي","english isthmian premier league":"دوري إسثميان الإنجليزي الممتاز","english northern premier league":"الدوري الشمالي الإنجليزي الممتاز","english southern football league":"دوري الجنوب الإنجليزي","english southern division one":"دوري الجنوب الإنجليزي — الدرجة الأولى","english istmian league one":"دوري إسثميان — الدرجة الأولى","scottish lowland football league":"دوري الأراضي المنخفضة الإسكتلندي","scottish highland football league":"دوري المرتفعات الإسكتلندي","scottish league two":"الدوري الإسكتلندي — الدرجة الرابعة","scottish league one":"الدوري الإسكتلندي — الدرجة الثالثة","scottish championship":"دوري البطولة الإسكتلندي","northern ireland premier league":"الدوري الأيرلندي الشمالي الممتاز","northern ireland central premier league":"دوري أيرلندا الشمالية المركزي","northern ireland football league championship":"دوري البطولة الأيرلندي الشمالي","spanish primera federacion group 1":"الدوري الإسباني — الدرجة الثالثة (مجموعة 1)","spanish primera federacion group 2":"الدوري الإسباني — الدرجة الثالثة (مجموعة 2)","spanish tercera division rfed":"الدوري الإسباني — الدرجة الرابعة","spanish primiera division rfed":"الدوري الإسباني — الدرجة الثالثة","spanish primera division rfed":"الدوري الإسباني — الدرجة الثالثة","italian campionato primavera 1":"الدوري الإيطالي للشباب (بريمافيرا)","italian serie c girone a":"الدوري الإيطالي — الدرجة الثالثة (أ)","italian serie c girone b":"الدوري الإيطالي — الدرجة الثالثة (ب)","italian serie c girone c":"الدوري الإيطالي — الدرجة الثالثة (ج)","brazil copa sao paulo junior":"كأس ساو باولو البرازيلية للشباب","qatar emir cup qualifiers":"تصفيات كأس أمير قطر","cup hoang tu qatar":"كأس أمير قطر","jordan women s league":"الدوري الأردني للسيدات","indian football league":"الدوري الهندي","spain la liga":"الدوري الإسباني","spanish la liga":"الدوري الإسباني","spain la liga 2":"الدوري الإسباني — الدرجة الثانية","spanish la liga 2":"الدوري الإسباني — الدرجة الثانية","spanish segunda division":"الدوري الإسباني — الدرجة الثانية","spanish segunda liga":"الدوري الإسباني — الدرجة الثانية","italian serie a":"الدوري الإيطالي","italy serie a":"الدوري الإيطالي","giai bong da serie a italia":"الدوري الإيطالي","giai bong đa serie a italia":"الدوري الإيطالي","france ligue 1":"الدوري الفرنسي","french ligue 1":"الدوري الفرنسي","french ligue 2":"الدوري الفرنسي — الدرجة الثانية","giai bong đa hang hai phap":"الدوري الفرنسي — الدرجة الثانية","english football league one":"الدوري الإنجليزي — الدرجة الثالثة","english football league two":"الدوري الإنجليزي — الدرجة الرابعة","england league 1":"الدوري الإنجليزي — الدرجة الثالثة","english league 1":"الدوري الإنجليزي — الدرجة الثالثة","english league 2":"الدوري الإنجليزي — الدرجة الرابعة","scottish premier league":"الدوري الإسكتلندي الممتاز","scotland premiership":"الدوري الإسكتلندي الممتاز","giai ngoai hang scotland":"الدوري الإسكتلندي الممتاز","giai vo đich quoc gia a rap xe ut":"الدوري السعودي للمحترفين","giai vo dich quoc gia a rap xe ut":"الدوري السعودي للمحترفين","australian a league":"الدوري الأسترالي","giai bong da serie c italia":"الدوري الإيطالي — الدرجة الثالثة","giai bong đa hang nhat morocco":"دوري المغرب — الدرجة الثانية","giai bong da hang nhat morocco":"دوري المغرب — الدرجة الثانية","giai bong đa vo đich quoc gia bo đao nha":"الدوري البرتغالي","giai bong da vo dich quoc gia bo dao nha":"الدوري البرتغالي","giai bong đa vo đich quoc gia tay ban nha":"الدوري الإسباني","giai bong da vo dich quoc gia tay ban nha":"الدوري الإسباني","giai vo đich malaysia":"الدوري الماليزي","giai vo dich malaysia":"الدوري الماليزي","super ligi":"الدوري التركي"};

function normNameKey(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const TR_PAIRS = [
  ['tch', 'تش'], ['ch', 'تش'], ['sh', 'ش'], ['th', 'ث'], ['kh', 'خ'], ['gh', 'غ'],
  ['ph', 'ف'], ['ck', 'ك'], ['qu', 'كو'], ['oo', 'و'], ['ee', 'ي'], ['ea', 'ي'],
  ['ou', 'و'], ['oa', 'و'], ['ai', 'ي'], ['ay', 'ي'], ['ey', 'ي'], ['ie', 'ي'],
  ['ei', 'ي'], ['au', 'و'], ['aw', 'و'], ['ts', 'تس'], ['tz', 'تس'], ['dj', 'ج'],
  ['a', 'ا'], ['b', 'ب'], ['c', 'ك'], ['d', 'د'], ['e', ''], ['f', 'ف'], ['g', 'غ'],
  ['h', 'ه'], ['i', 'ي'], ['j', 'ج'], ['k', 'ك'], ['l', 'ل'], ['m', 'م'], ['n', 'ن'],
  ['o', 'و'], ['p', 'ب'], ['q', 'ق'], ['r', 'ر'], ['s', 'س'], ['t', 'ت'], ['u', 'و'],
  ['v', 'ف'], ['w', 'و'], ['x', 'كس'], ['y', 'ي'], ['z', 'ز'],
];

function translitWord(w) {
  let s = String(w || '').toLowerCase();
  let out = '';
  let i = 0;
  let atStart = true;
  while (i < s.length) {
    let hit = null;
    for (const [a, b] of TR_PAIRS) {
      if (s.startsWith(a, i)) { hit = [a, b]; break; }
    }
    if (!hit) { i++; continue; }
    let rep = hit[1];
    /* a vowel only survives at the start of a word, as a seat for hamza */
    if (rep === 'ا' && !atStart) rep = '';
    if (rep) { out += rep; atStart = false; }
    i += hit[0].length;
  }
  return out;
}

function translitAr(name) {
  return String(name || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (/^al$/i.test(w) ? 'ال' : translitWord(w)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lookupDict(dict, key) {
  if (!key) return '';
  /* the bare club name first: "Juventus F.C." must resolve like "Juventus" */
  const stripped = key
    .replace(/\b(fc|sc|club|cf|ac|afc|cd|ca|sv|ssc|as|rc)\b/g, '')
    .replace(/\b([a-z])\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped && dict[stripped]) return dict[stripped];
  if (dict[key]) return dict[key];
  return '';
}

function arabicTeam(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  if (/[\u0600-\u06FF]/.test(raw)) return raw;
  const key = normNameKey(raw);
  const direct = lookupDict(AR_TEAM, key);
  if (direct) return direct;

  /* youth and reserve sides: translate the parent club, then tag it */
  const m = raw.match(/\s+(U-?\d{2}|Youth|Reserves?|B)$/i);
  if (m) {
    const base = raw.slice(0, raw.length - m[0].length).trim();
    const b = lookupDict(AR_TEAM, normNameKey(base)) || translitAr(base);
    const tag = /youth|reserve/i.test(m[1]) ? 'رديف' : 'تحت ' + m[1].replace(/\D/g, '');
    return (b + ' ' + tag).trim();
  }
  const cleaned = raw
    .replace(/\b(F\.?C\.?|S\.?C\.?|A\.?F\.?C\.?|C\.?F\.?|A\.?C\.?|S\.?S\.?C\.?|Club|Calcio|1909|1913|1899)\b\.?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return translitAr(cleaned || raw);
}

function arabicLeague(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  if (/[\u0600-\u06FF]/.test(raw)) return raw;
  const key = normNameKey(raw);
  return lookupDict(AR_LEAGUE, key) || AR_LEAGUE[key] || '';
}

/* Arabic broadcast: matchora labels every channel with a language; beIN,
   Thmanyah, Starzplay and Dubai Sports are Arabic even when the label says
   "Other". */
const ARABIC_CHANNEL_RE = /(arabic|عرب|thmanyah|ثمانية|starzplay|dubai\s*sport|abu\s*dhabi\s*sport|alkass|الكأس|ssc\s*\d|mbc|on\s*sport|dmc\s*sport|shahid|الرياضية)/i;

const KNOWN_LANG_RE = /^(english|french|german|italian|spanish|portuguese|nordic|balkan|polish|turkish|dutch|greek|russian|romanian|bulgarian|czech|hungarian|serbian|croatian|slovak|slovenian|danish|swedish|norwegian|finnish|arabic)/i;

function isArabicChannel(name, lang) {
  const l = String(lang || '');
  if (/arabic|عربي/i.test(l)) return true;
  const n = String(name || '');
  if (ARABIC_CHANNEL_RE.test(n)) return true;
  /* beIN is Arabic in the region but also sells English and French feeds, so
     it only counts when the label does not name another language */
  if (/bein\s*sports?/i.test(n) && !KNOWN_LANG_RE.test(l)) return true;
  return false;
}


/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extra,
    },
  });

const now = () => Math.floor(Date.now() / 1000);

function csv(v, fallback) {
  const s = String(v || '').trim();
  if (!s) return fallback;
  return s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

/** host allowlist match, supports "*.example.com" */
function hostAllowed(host, list) {
  host = String(host || '').toLowerCase();
  if (!host) return false;
  for (const rule of list) {
    if (rule === host) return true;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(1); // ".example.com"
      if (host.endsWith(suffix)) return true;
    }
  }
  return false;
}

/** run fn over items with a concurrency cap */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (true) {
      const idx = i++;
      if (idx >= items.length) return;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch (e) {
        out[idx] = { ok: false, error: String(e && e.message ? e.message : e) };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** fetch with a hard timeout; Workers supports AbortSignal.timeout */
async function fetchT(url, init = {}, ms = 12000) {
  const opts = { ...init };
  try {
    opts.signal = AbortSignal.timeout(ms);
  } catch (_) {
    /* older runtime: no timeout */
  }
  return fetch(url, opts);
}

/* ------------------------------------------------------------------ */
/* football filter                                                     */
/* ------------------------------------------------------------------ */

/* Sports that are definitely not football. Word-boundary-ish on purpose:
   "nba" must not match inside another word. */
const OTHER_SPORTS = [
  'nba', 'wnba', 'nba g league', 'nbl', 'wnbl', 'kbl', 'wkbl', 'wkleague', 'k league basketball',
  'nfl', 'ncaa american football', 'american football', 'college football',
  'mlb', 'baseball', 'kbo', 'npb',
  'nhl', 'ice hockey', 'hockey',
  'basketball', 'euroleague', 'eurobasket', 'acb',
  'tennis', 'atp', 'wta', 'grand slam',
  'volleyball', 'handball', 'futsal', 'beach soccer',
  'cricket', 'rugby', 'rugby union', 'rugby league', 'six nations', 'super rugby',
  'mma', 'ufc', 'boxing', 'wrestling', 'darts', 'pdc', 'snooker', 'pool', 'bowls',
  'golf', 'pga', 'formula 1', 'f1', 'motogp', 'nascar', 'indycar',
  'badminton', 'table tennis', 'squash', 'water polo', 'netball', 'pesapallo',
  'esports', 'csgo', 'league of legends', 'valorant', 'dota',
  'athletics', 'swimming', 'cycling', 'horse racing', 'greyhound',
];

/* Football competitions. Deliberately broad: "cup", "league", "liga", "serie",
   "division", "dawri" and the Arabic equivalents cover almost everything. */
const FOOTBALL_RE = new RegExp(
  [
    'premier', 'primera', 'primeira', 'liga', 'ligue', 'serie', 'bundesliga',
    'champions', 'championship', 'europa', 'conference', 'copa', 'coupe', 'copa',
    'cup', 'copa', 'taça', 'taca', 'pokal', 'kupa',
    'division', 'divisie', 'eredivisie', 'ekstraklasa', 'allsvenskan', 'eliteserien',
    'superliga', 'super liga', 'super lig', 'supersport', 'süper lig', 'super league',
    'pro league', 'professional league', 'stars league', 'national league',
    'leagues cup', 'concacaf', 'conmebol', 'caf', 'afc', 'uefa', 'fifa', 'ofc',
    'world cup', 'club world', 'nations league', 'afcon', 'africa cup', 'arab cup',
    'gulf cup', 'asian cup', 'copa america', 'euro 20', 'euro u',
    'botola', 'algéri', 'algerie', 'tunisian', 'egypt', 'misr', 'saudi', 'roshn',
    'iraq', 'jordan', 'lebanese', 'syrian', 'oman', 'bahraini', 'yemeni',
    'libyan', 'sudanese', 'kuwait', 'qatar', 'emirates', 'uae', 'gulf',
    'mls', 'usl', 'liga mx', 'brasileir', 'argentine', 'primera nacional',
    'j1', 'j2', 'j3', 'k league', 'kleague', 'chinese super', 'a-league', 'a league',
    'w-league', 'w league', 'npl', 'usl', 'ethiopia', 'uganda', 'tanzania', 'kenya',
    'dawri', 'douri', 'كأس', 'الدوري', 'دوري', 'بطولة', 'كاس',
  ]
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'),
  'i'
);

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

function isOtherSport(league) {
  const l = norm(league);
  if (!l) return false;
  for (const kw of OTHER_SPORTS) {
    if (kw.length <= 4) {
      // short tokens need a boundary so "nba" does not hit inside a word
      const re = new RegExp('(^|[^a-z])' + kw + '([^a-z]|$)', 'i');
      if (re.test(l)) return true;
    } else if (l.includes(kw)) {
      return true;
    }
  }
  return false;
}

function classifyLeague(league) {
  const l = norm(league);
  if (!l) return 'unknown';
  if (isOtherSport(l)) return 'other';
  if (FOOTBALL_RE.test(l)) return 'football';
  return 'unknown';
}

/* ------------------------------------------------------------------ */
/* normalisation                                                       */
/* ------------------------------------------------------------------ */

function teamKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, '');
}

function matchKey(m) {
  if (m.id) return String(m.id);
  const h = String(m.home_team_name || m.home || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  const a = String(m.away_team_name || m.away || '')
    .toLowerCase()
    .replace(/\s+/g, '-');
  const t = Math.floor(Number(m.match_time || m.kickoff || 0) / 3600) * 3600;
  return `${h}-${a}-${t}`;
}

function normStatus(s) {
  const st = String(s || '').toLowerCase().trim();
  if (!st) return 'vs';
  if (/^(live|inprogress|in_play|1h|2h|ht|bt|q[1-4]|l|playing)$/.test(st)) return 'live';
  if (/^(ended|finished|ft|fulltime|full_time|f|done|aet|pen|after)/.test(st)) return 'ended';
  if (/^(vs|upcoming|notstarted|not_started|ns|soon|scheduled|tbd|postp)/.test(st)) return 'vs';
  return 'vs';
}

function kindOf(url, type) {
  const u = String(url || '').toLowerCase();
  const t = String(type || '').toLowerCase();
  if (t === 'embed' || t === 'iframe') return 'embed';
  if (u.includes('.m3u8')) return 'hls';
  if (u.includes('.mpd')) return 'dash';
  if (u.includes('/embed/') || u.includes('embed_url')) return 'embed';
  if (/\.(mp4|webm|mkv)(\?|$)/.test(u)) return 'file';
  return 'hls';
}

/* ------------------------------------------------------------------ */
/* RapidAPI                                                            */
/* ------------------------------------------------------------------ */

async function rapidPage(headers, page) {
  const url = `${RAPID_BASE}/matches?page=${page}`;
  const res = await fetchT(url, { headers }, 12000);
  if (!res.ok) {
    return { ok: false, status: res.status, error: `upstream ${res.status}` };
  }
  const data = await res.json();
  const list = Array.isArray(data.matches) ? data.matches : [];
  return {
    ok: true,
    status: res.status,
    matches: list,
    pagination: data.pagination || {},
    rateLimit: {
      limit: res.headers.get('x-ratelimit-requests-limit'),
      remaining: res.headers.get('x-ratelimit-requests-remaining'),
    },
  };
}

async function fetchRapid(env) {
  const key = env.RAPIDAPI_KEY;
  if (!key) return { ok: false, error: 'RAPIDAPI_KEY is not set', matches: [] };

  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': RAPID_HOST };
  const maxPages = Math.max(1, Math.min(50, Number(env.MAX_PAGES || 25)));

  const first = await rapidPage(headers, 1);
  if (!first.ok) return { ok: false, error: first.error, matches: [], status: first.status };

  const totalPages = Math.min(Number(first.pagination.totalPages || 1) || 1, maxPages);
  const rest = [];
  for (let p = 2; p <= totalPages; p++) rest.push(p);

  const more = rest.length ? await mapLimit(rest, 5, (p) => rapidPage(headers, p)) : [];

  let matches = [...first.matches];
  let pagesOk = 1;
  let pagesFailed = 0;
  for (const r of more) {
    if (r && r.ok) {
      matches = matches.concat(r.matches);
      pagesOk++;
    } else {
      pagesFailed++;
    }
  }

  return {
    ok: true,
    matches,
    pagesOk,
    pagesFailed,
    totalPages,
    total: first.pagination.total || matches.length,
    rateLimit: first.rateLimit,
  };
}

/* ------------------------------------------------------------------ */
/* matchora                                                            */
/* ------------------------------------------------------------------ */

async function fetchMatchora(env) {
  const out = { ok: false, soccer: [], error: null };
  try {
    const res = await fetchT(`${MATCHORA_BASE}/api/v1/live`, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_UA },
    }, 10000);
    if (!res.ok) {
      out.error = `matchora ${res.status}`;
      return out;
    }
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    out.ok = true;
    out.total = events.length;
    out.soccer = events.filter((e) => String(e.sport || '').toLowerCase() === 'soccer');
  } catch (e) {
    out.error = String(e && e.message ? e.message : e);
  }
  return out;
}

function matchoraServers(event, env) {
  const embedBase = (env.MATCHORA_EMBED || MATCHORA_BASE).replace(/\/+$/, '');
  const channels = Array.isArray(event.channels) ? event.channels : [];
  return channels
    .filter((ch) => ch && ch.id && ch.dead !== true)
    .map((ch, i) => {
      const lang = ch.lang || '';
      return {
        sid: 'mo_' + ch.id,
        name: ch.name || `خادم ${i + 1}`,
        url: `${embedBase}/embed/channel/${ch.id}`,
        kind: 'embed',
        embed: true,
        quality: ch.quality || '',
        country: ch.country || '',
        lang,
        arabic: isArabicChannel(ch.name, lang),
        watching: Number(ch.watching) || 0,
        order: i + 1,
        source: 'matchora',
      };
    })
    .sort((a, b) => (b.arabic ? 1 : 0) - (a.arabic ? 1 : 0) || (b.watching || 0) - (a.watching || 0));
}

/* The schedule feed is what fills the coming days and carries the Arabic
   channels: one call per Cairo day, cached, so a sweep costs seven upstream
   fetches at most every quarter of an hour. */
function cairoDate(offset) {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

async function matchoraDay(env, date) {
  const cacheKey = 'https://kora-cache.internal/mo/day/v2/' + date;
  const cached = await cacheGet(cacheKey);
  if (cached) return cached;
  try {
    const res = await fetchT(`${MATCHORA_BASE}/api/v1/schedule?date=${date}`, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_UA },
    }, 12000);
    if (!res.ok) return { date, ok: false, events: [] };
    const data = await res.json();
    const events = (Array.isArray(data.events) ? data.events : [])
      .filter((e) => String(e.sport || '').toLowerCase() === 'soccer');
    const out = { date, ok: true, events };
    const ttl = Math.max(300, Math.min(3600, Number(env.SCHEDULE_TTL || 900)));
    await cachePut(cacheKey, out, ttl);
    return out;
  } catch (e) {
    return { date, ok: false, events: [], error: String(e && e.message ? e.message : e) };
  }
}

async function fetchMatchoraSchedule(env) {
  const days = Math.max(0, Math.min(10, Number(env.SCHEDULE_DAYS || 6)));
  const dates = [];
  for (let i = 0; i <= days; i++) dates.push(cairoDate(i));
  const results = await mapLimit(dates, 3, (d) => matchoraDay(env, d));
  const events = [];
  for (const r of results) if (r && Array.isArray(r.events)) events.push(...r.events);
  return { ok: results.some((r) => r && r.ok), events, days: dates };
}

/* ------------------------------------------------------------------ */
/* build the unified list                                              */
/* ------------------------------------------------------------------ */

/* A direct HLS server plays in the native player with quality control; a
   matchora channel is a third-party iframe. Both are useful, so alternate
   them instead of letting 65 iframe channels push the direct ones out. */
function mixServers(all, max) {
  const ar = all.filter((s) => s.arabic);
  const rapid = all.filter((s) => !s.arabic && s.source === 'rapid');
  const mo = all.filter((s) => !s.arabic && s.source === 'matchora')
    .sort((a, b) => (b.watching || 0) - (a.watching || 0));
  const out = ar.slice();
  let i = 0;
  let j = 0;
  while (out.length < max && (i < rapid.length || j < mo.length)) {
    if (i < rapid.length) out.push(rapid[i++]);
    if (out.length < max && j < mo.length) out.push(mo[j++]);
  }
  return out.slice(0, max);
}

/* The upstream feed answers in several languages, so the same fixture can
   arrive twice: "Manchester City vs Tottenham Hotspur" and the Vietnamese
   rendering of it. Keep one, and keep the copy that has the streams. */
function nameTokens(s) {
  return new Set(normNameKey(s).split(' ').filter((t) => t.length > 2));
}
function tokensOverlap(a, b) {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  for (const t of ta) if (tb.has(t)) return true;
  return false;
}
function dedupeMatches(list) {
  const out = [];
  for (const m of list) {
    let dup = null;
    for (const o of out) {
      if (Math.abs((o.match_time || 0) - (m.match_time || 0)) > 3600) continue;
      const hk = teamKey(o.home_team_name) === teamKey(m.home_team_name);
      const ak = teamKey(o.away_team_name) === teamKey(m.away_team_name);
      if (!hk && !ak) continue;                       /* one side must be exact */
      const hs = hk || tokensOverlap(o.home_team_name, m.home_team_name);
      const as = ak || tokensOverlap(o.away_team_name, m.away_team_name);
      if (hs && as) { dup = o; break; }
    }
    if (!dup) { out.push(m); continue; }
    if ((m.servers || []).length > (dup.servers || []).length) {
      dup.servers = m.servers;
      dup.sources = [...new Set([...(dup.sources || []), ...(m.sources || [])])];
    } else {
      dup.sources = [...new Set([...(dup.sources || []), ...(m.servers ? (m.sources || []) : [])])];
    }
    if (!arabicLeague(dup.league_name) && arabicLeague(m.league_name)) dup.league_name = m.league_name;
    if ((m.homeTeamScore ?? '') !== '' && (dup.homeTeamScore ?? '') === '') {
      dup.homeTeamScore = m.homeTeamScore;
      dup.awayTeamScore = m.awayTeamScore;
    }
    if (m.match_status === 'live' && dup.match_status !== 'live') dup.match_status = 'live';
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* importance                                                          */
/* ------------------------------------------------------------------ */
/*
 * Ordering the list by "who would care most". Two inputs, both visible in
 * the response so the order can be explained: the competition, and whether
 * one of the two clubs is a name people follow. Live matches and matches
 * with an Arabic channel get a small lift.
 */
const LEAGUE_WEIGHT = [
  [/world cup|كأس العالم/i, 100],
  [/champions league|دوري أبطال أوروبا|أبطال أفريقيا|caf champions/i, 96],
  [/premier league|الدوري الإنجليزي/i, 94],
  [/egypt|مصر|misr/i, 92],
  [/la liga|الدوري الإسباني/i, 90],
  [/serie a|الدوري الإيطالي/i, 88],
  [/afcon|africa cup|كأس أمم أفريقيا|arab cup|كأس العرب/i, 87],
  [/bundesliga/i, 85],
  [/ligue 1|الدوري الفرنسي/i, 82],
  [/saudi|السعودي/i, 80],
  [/europa league|الدوري الأوروبي/i, 78],
  [/eredivisie|primeira liga|liga portugal|الدوري البرتغالي|الدوري الهولندي/i, 70],
  [/mls|liga mx|brasileir|الدوري البرازيلي|الدوري الأمريكي/i, 62],
  [/uae|الإمارات|qatar|قطر|kuwait|الكويت|iraq|العراق|jordan|الأردن|morocco|المغرب|tunisia|تونس|algeria|الجزائر/i, 66],
  [/cup|كأس/i, 58],
];
const BIG_TEAMS = [
  'real madrid', 'barcelona', 'atletico madrid', 'manchester united', 'manchester city',
  'liverpool', 'arsenal', 'chelsea', 'tottenham', 'bayern', 'borussia dortmund',
  'juventus', 'ac milan', 'inter', 'napoli', 'psg', 'paris saint', 'benfica', 'porto',
  'al ahly', 'zamalek', 'pyramids', 'al hilal', 'al nassr', 'al ittihad', 'al ahli',
  'esperance', 'wydad', 'raja', 'boca juniors', 'river plate', 'flamengo', 'palmeiras',
];

function importanceOf(m) {
  let score = 20;
  let reason = '';
  const league = String(m.league_name || '');
  for (const [re, w] of LEAGUE_WEIGHT) {
    if (re.test(league)) { score = Math.max(score, w); reason = m.league_ar || league; break; }
  }
  const h = String(m.home_team_name || '').toLowerCase();
  const a = String(m.away_team_name || '').toLowerCase();
  const big = BIG_TEAMS.some((t) => h.includes(t) || a.includes(t));
  if (big) { score += 22; reason = reason ? reason + ' · فريق جماهيري' : 'فريق جماهيري'; }
  if (m.match_status === 'live') { score += 14; reason = (reason ? reason + ' · ' : '') + 'مباشر الآن'; }
  if ((m.arabic_servers || 0) > 0) { score += 8; reason = (reason ? reason + ' · ' : '') + 'بث عربي متاح'; }
  if (!reason) reason = 'مباراة عادية';
  return { score, reason };
}

/* ------------------------------------------------------------------ */
/* is a stream actually alive?                                         */
/* ------------------------------------------------------------------ */
async function streamAlive(url, env) {
  let parsed;
  try { parsed = new URL(url); } catch (_) { return false; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const hosts = csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS);
  if (!hostAllowed(parsed.hostname, hosts)) return false;

  const cacheKey = new Request('https://kora-cache.internal/alive/' + encodeURIComponent(url));
  const hit = await caches.default.match(cacheKey);
  if (hit) return (await hit.json()).ok === true;

  let ok = false;
  try {
    const res = await fetchT(url, {
      headers: { 'user-agent': DEFAULT_UA, accept: '*/*', referer: 'https://www.goaldaddyth.com/' },
      redirect: 'follow',
    }, 5000);
    if (res.ok) {
      const reader = res.body && res.body.getReader ? res.body.getReader() : null;
      if (reader) {
        const { value } = await reader.read();
        reader.cancel().catch(() => {});
        const head = value ? new TextDecoder().decode(value.slice(0, 64)) : '';
        ok = head.includes('#EXTM3U') || !head;
      } else {
        ok = true;
      }
    }
  } catch (_) { ok = false; }

  const body = new Response(JSON.stringify({ ok, at: now() }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=120' },
  });
  await caches.default.put(cacheKey, body);
  return ok;
}

/*
 * The upstream feed keeps reporting "live" for fixtures that ended hours ago,
 * and their streams are dead. Do not trust the clock alone and do not trust
 * the feed alone: for a match the feed still calls live long after kickoff,
 * ask its own streams. Only when none of them answers is the match finished.
 */
async function verifyLiveMatches(matches, env) {
  const staleMin = Math.max(90, Math.min(600, Number(env.STALE_LIVE_MINUTES || 190)));
  const cutoff = now() - staleMin * 60;
  const suspects = matches.filter(
    (m) => m.match_status === 'live' && m.match_time && m.match_time < cutoff && m.servers.some((s) => s.kind !== 'embed')
  );
  if (!suspects.length) return { checked: 0, ended: 0 };

  const results = await mapLimit(suspects.slice(0, 8), 6, async (m) => {
    const urls = m.servers.filter((s) => s.kind !== 'embed').slice(0, 2).map((s) => s.url);
    let alive = false;
    for (const u of urls) {
      if (await streamAlive(u, env)) { alive = true; break; }
    }
    return { m, alive };
  });

  let ended = 0;
  for (const r of results) {
    if (!r || !r.m) continue;
    if (r.alive) {
      r.m.status_verified = 'stream-alive';
    } else {
      r.m.match_status = 'ended';
      r.m.status_verified = 'streams-dead';
      ended++;
    }
  }
  return { checked: results.length, ended };
}

function buildMatches(rapid, matchora, env) {
  const maxServers = Math.max(1, Math.min(120, Number(env.MAX_SERVERS || 60)));
  const includeUnknown = String(env.INCLUDE_UNKNOWN || '1') !== '0';
  const byKey = new Map();
  const unknownLeagues = new Set();
  const droppedLeagues = new Set();

  /* --- RapidAPI --- */
  for (const m of rapid.matches || []) {
    const home = String(m.home_team_name || '').trim();
    const away = String(m.away_team_name || '').trim();
    if (!home || !away) continue;

    const cls = classifyLeague(m.league_name);
    if (cls === 'other') {
      droppedLeagues.add(String(m.league_name || ''));
      continue;
    }
    if (cls === 'unknown') {
      unknownLeagues.add(String(m.league_name || ''));
      if (!includeUnknown) continue;
    }

    const key = matchKey(m);
    if (byKey.has(key)) continue;

    const servers = (Array.isArray(m.servers) ? m.servers : [])
      .filter((s) => s && s.url)
      .map((s, i) => {
        const header = s.header && typeof s.header === 'object' ? s.header : {};
        return {
          sid: 'api_' + i,
          name: s.name || `خادم ${i + 1}`,
          url: s.url,
          kind: kindOf(s.url, s.type),
          embed: kindOf(s.url, s.type) === 'embed',
          quality: s.quality || '',
          // a hint only: the real answer comes from /api/probe
          needsProxyHint: Boolean(header.referer || header.Referer || header['user-agent']),
          referer: header.referer || header.Referer || '',
          ua: header['user-agent'] || header['User-Agent'] || '',
          order: i + 1,
          source: 'rapid',
          lang: '',
          arabic: false,
        };
      });

    byKey.set(key, {
      id: key,
      home_team_name: home,
      away_team_name: away,
      home_team_logo: m.home_team_logo || '',
      away_team_logo: m.away_team_logo || '',
      league_name: m.league_name || '',
      league_logo: m.league_logo || '',
      match_time: Number(m.match_time) || 0,
      match_status: normStatus(m.match_status),
      raw_status: m.match_status || '',
      homeTeamScore: m.homeTeamScore ?? '',
      awayTeamScore: m.awayTeamScore ?? '',
      servers,
      sources: ['rapid'],
    });
  }

  /* --- matchora, merged onto rapid matches or added on its own --- */
  const index = new Map();
  for (const [key, m] of byKey) {
    index.set(teamKey(m.home_team_name) + '__' + teamKey(m.away_team_name), key);
    index.set(teamKey(m.away_team_name) + '__' + teamKey(m.home_team_name), key);
  }

  for (const ev of matchora.soccer || []) {
    const home = String(ev.home || '').trim();
    const away = String(ev.away || '').trim();
    if (!home || !away) continue;

    const direct = index.get(teamKey(home) + '__' + teamKey(away));
    const kickoff = Number(ev.kickoff) || 0;

    let target = direct ? byKey.get(direct) : null;

    /* if the name index missed, allow a time-proximity match (2h) so a
       renamed team still lands on the right fixture */
    if (!target && kickoff) {
      for (const m of byKey.values()) {
        if (Math.abs((m.match_time || 0) - kickoff) > 7200) continue;
        const a = teamKey(m.home_team_name);
        const b = teamKey(m.away_team_name);
        if ((a.includes(teamKey(home)) || teamKey(home).includes(a)) &&
            (b.includes(teamKey(away)) || teamKey(away).includes(b))) {
          target = m;
          break;
        }
      }
    }

    const servers = matchoraServers(ev, env).slice(0, maxServers);
    const moLive = ev.live === true || ev.finished === true || ev.status;

    if (target) {
      const seen = new Set(target.servers.map((s) => s.url));
      for (const s of servers) if (!seen.has(s.url)) target.servers.push(s);
      if (!target.sources.includes('matchora')) target.sources.push('matchora');
      target.matchora = {
        id: ev.id,
        live: ev.live === true,
        finished: ev.finished === true,
        status: ev.status || '',
        minute: ev.minute || '',
        score: ev.score || '',
        watching: ev.watching || 0,
      };
      // matchora's own live flag is the best signal we have
      if (ev.finished === true) target.match_status = 'ended';
      else if (ev.live === true) target.match_status = 'live';
      if (ev.score && String(ev.score).includes('-')) {
        const [hs, as] = String(ev.score).split('-');
        if (target.homeTeamScore === '' || target.homeTeamScore == null) target.homeTeamScore = hs.trim();
        if (target.awayTeamScore === '' || target.awayTeamScore == null) target.awayTeamScore = as.trim();
      }
      continue;
    }

    /* matchora-only fixture */
    const key = `${String(home).toLowerCase().replace(/\s+/g, '-')}-${String(away)
      .toLowerCase()
      .replace(/\s+/g, '-')}-${Math.floor(kickoff / 3600) * 3600}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      id: key,
      home_team_name: home,
      away_team_name: away,
      home_team_logo: ev.home_badge || '',
      away_team_logo: ev.away_badge || '',
      league_name: ev.league || '',
      league_logo: ev.league_badge || '',
      match_time: kickoff,
      match_status: ev.finished ? 'ended' : ev.live ? 'live' : 'vs',
      raw_status: ev.status || '',
      homeTeamScore: String(ev.score || '').includes('-') ? String(ev.score).split('-')[0].trim() : '',
      awayTeamScore: String(ev.score || '').includes('-') ? String(ev.score).split('-')[1].trim() : '',
      servers,
      sources: ['matchora'],
      matchora: {
        id: ev.id,
        live: ev.live === true,
        finished: ev.finished === true,
        status: ev.status || '',
        minute: ev.minute || '',
        score: ev.score || '',
        watching: ev.watching || 0,
      },
    });
  }

  let matches = [...byKey.values()].map((m) => {
    m.servers = mixServers(m.servers, maxServers);
    return m;
  });

  matches = dedupeMatches(matches);

  for (const m of matches) {
    m.home_team_ar = arabicTeam(m.home_team_name);
    m.away_team_ar = arabicTeam(m.away_team_name);
    m.league_ar = arabicLeague(m.league_name);
    m.arabic_servers = m.servers.filter((s) => s.arabic).length;
    m.servers_total = m.servers.length;
    const imp = importanceOf(m);
    m.importance = imp.score;
    m.importance_reason = imp.reason;
  }

  /* biggest first; kickoff breaks the tie */
  matches.sort((a, b) => (b.importance || 0) - (a.importance || 0) || (a.match_time || 0) - (b.match_time || 0));

  return {
    matches,
    meta: {
      total: matches.length,
      live: matches.filter((m) => m.match_status === 'live').length,
      withArabic: matches.filter((m) => m.arabic_servers > 0).length,
      arabicStreams: matches.reduce((n, m) => n + (m.arabic_servers || 0), 0),
      droppedLeagues: [...droppedLeagues].slice(0, 40),
      unknownLeagues: [...unknownLeagues].slice(0, 40),
    },
  };
}

/* ------------------------------------------------------------------ */
/* cached aggregate                                                    */
/* ------------------------------------------------------------------ */
/*
 * Quota arithmetic, because this is the thing that kills the site.
 *
 * A RapidAPI key on the 20,000-requests-a-month plan can afford roughly
 * 666 requests a day, about 28 an hour. One page sweep is 22 requests.
 * So the two tiers below are sized to fit that budget:
 *
 *   hot tier   page 1 only  -> HOT_TTL  (180 s) = 20 req/hour  = 480/day
 *   full tier  all 22 pages -> FULL_TTL (6 h)   = 22 req x 4   =  88/day
 *                                                        total ~= 568/day
 *                                                        ~= 17,000/month
 *
 * Live scores do not depend on that budget: matchora's /api/v1/live is free
 * and has no quota, so it is refreshed every 45 s regardless.
 */

async function cacheGet(key) {
  const hit = await caches.default.match(new Request(key));
  return hit ? hit.json() : null;
}
async function cachePut(key, value, ttl) {
  const res = new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${ttl}` },
  });
  await caches.default.put(new Request(key), res);
}

async function rapidHot(env) {
  const key = env.RAPIDAPI_KEY;
  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': RAPID_HOST };
  const hotTtl = Math.max(60, Math.min(900, Number(env.HOT_TTL || 180)));
  const cacheKey = 'https://kora-cache.internal/rapid/hot/v1';

  const cached = await cacheGet(cacheKey);
  if (cached) return { ...cached, fromCache: true };

  const r = await rapidPage(headers, 1);
  if (!r.ok) return { ok: false, error: r.error, matches: [], fromCache: false };
  const out = {
    ok: true,
    matches: r.matches,
    totalPages: Number(r.pagination.totalPages || 1) || 1,
    total: Number(r.pagination.total || r.matches.length) || r.matches.length,
    rateLimit: r.rateLimit,
    at: now(),
  };
  await cachePut(cacheKey, out, hotTtl);
  return { ...out, fromCache: false };
}

async function rapidFull(env) {
  const key = env.RAPIDAPI_KEY;
  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': RAPID_HOST };
  const fullTtl = Math.max(600, Math.min(86400, Number(env.FULL_TTL || 21600)));
  const maxPages = Math.max(1, Math.min(50, Number(env.MAX_PAGES || 25)));
  const cacheKey = 'https://kora-cache.internal/rapid/full/v1';

  const cached = await cacheGet(cacheKey);
  if (cached) return { ...cached, fromCache: true };

  const first = await rapidPage(headers, 1);
  if (!first.ok) return { ok: false, error: first.error, matches: [], fromCache: false };

  const totalPages = Math.min(Number(first.pagination.totalPages || 1) || 1, maxPages);
  const rest = [];
  for (let p = 2; p <= totalPages; p++) rest.push(p);
  const more = rest.length ? await mapLimit(rest, 5, (p) => rapidPage(headers, p)) : [];

  let matches = [...first.matches];
  let pagesFailed = 0;
  for (const r of more) {
    if (r && r.ok) matches = matches.concat(r.matches);
    else pagesFailed++;
  }

  const out = {
    ok: true,
    matches,
    pagesOk: 1 + more.filter((r) => r && r.ok).length,
    pagesFailed,
    totalPages,
    total: Number(first.pagination.total || matches.length) || matches.length,
    rateLimit: first.rateLimit,
    at: now(),
  };
  /* only cache a sweep that actually got most pages, otherwise retry sooner */
  const ttl = pagesFailed > totalPages / 2 ? 600 : fullTtl;
  await cachePut(cacheKey, out, ttl);
  return { ...out, fromCache: false };
}

function mergeRapid(hot, full) {
  const byId = new Map();
  for (const m of full.matches || []) byId.set(matchKey(m), m);
  /* page 1 is fresher: it wins on duplicates */
  for (const m of hot.matches || []) byId.set(matchKey(m), m);
  return {
    ok: hot.ok || full.ok,
    matches: [...byId.values()],
    error: !hot.ok && !full.ok ? hot.error || full.error : null,
    pagesOk: full.pagesOk || 0,
    pagesFailed: full.pagesFailed || 0,
    totalPages: full.totalPages || hot.totalPages || 0,
    total: full.total || hot.total || 0,
    rateLimit: hot.rateLimit || full.rateLimit,
  };
}

async function getMatches(env, ctx) {
  const listTtl = Math.max(15, Math.min(300, Number(env.CACHE_TTL || 45)));
  const freshKey = 'https://kora-cache.internal/list/v2';
  const staleKey = 'https://kora-cache.internal/list/stale/v2';

  const cached = await cacheGet(freshKey);
  if (cached) return json(cached, 200, { 'x-kora-cache': 'hit' });

  if (!env.RAPIDAPI_KEY) {
    return json({ ok: false, error: 'RAPIDAPI_KEY is not set', matches: [] }, 500);
  }

  const [hot, full, matchora, schedule] = await Promise.all([
    rapidHot(env), rapidFull(env), fetchMatchora(env), fetchMatchoraSchedule(env),
  ]);
  const rapid = mergeRapid(hot, full);

  /* live data wins on scores; the schedule fills the coming days and the
     channels for fixtures that are not in play yet */
  const moById = new Map();
  for (const e of schedule.events || []) moById.set(String(e.id), e);
  for (const e of matchora.soccer || []) {
    const prev = moById.get(String(e.id)) || {};
    moById.set(String(e.id), { ...prev, ...e });
  }
  const moAll = {
    ok: matchora.ok || schedule.ok,
    soccer: [...moById.values()],
    total: moById.size,
    error: matchora.error || null,
    days: schedule.days || [],
  };

  if (!rapid.ok && !matchora.ok) {
    const stale = await cacheGet(staleKey);
    if (stale) {
      stale.stale = true;
      stale.error = rapid.error || matchora.error || 'upstream unavailable';
      return json(stale, 200, { 'x-kora-cache': 'stale' });
    }
    return json({ ok: false, error: rapid.error || moAll.error || 'upstream unavailable', matches: [] }, 503);
  }

  const built = buildMatches(rapid, moAll, env);
  const verify = await verifyLiveMatches(built.matches, env);
  built.meta.live = built.matches.filter((m) => m.match_status === 'live').length;
  const body = {
    ok: true,
    updated: now(),
    stale: false,
    matches: built.matches,
    meta: {
      ...built.meta,
      rapid: {
        ok: rapid.ok,
        pagesOk: rapid.pagesOk,
        pagesFailed: rapid.pagesFailed,
        totalPages: rapid.totalPages,
        total: rapid.total,
        rateLimit: rapid.rateLimit,
        hotFromCache: hot.fromCache,
        fullFromCache: full.fromCache,
        error: rapid.error || null,
      },
      verified: verify,
      matchora: {
        ok: moAll.ok,
        soccer: moAll.soccer.length,
        total: moAll.total,
        days: moAll.days,
        error: moAll.error,
      },
    },
  };

  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(Promise.all([cachePut(freshKey, body, listTtl), cachePut(staleKey, body, 86400)]));
  } else {
    await Promise.all([cachePut(freshKey, body, listTtl), cachePut(staleKey, body, 86400)]);
  }

  return json(body, 200, { 'x-kora-cache': 'miss' });
}

/* ------------------------------------------------------------------ */
/* probe + proxy                                                       */
/* ------------------------------------------------------------------ */

function siteOriginHost(env) {
  const o = csv(env && env.ALLOWED_ORIGINS, ['https://korapluslive.online'])[0] || '';
  return o.replace(/^https?:\/\//, '');
}

function upstreamHeaders(url, req, env) {
  const u = new URL(req.url);
  const referer = u.searchParams.get('r') || '';
  const ua = u.searchParams.get('ua') || '';
  const siteOrigin = csv(env && env.ALLOWED_ORIGINS, ['https://korapluslive.online'])[0];
  const h = {
    'user-agent': ua || DEFAULT_UA,
    accept: '*/*',
    'accept-language': 'en-US,en;q=0.9',
    /* send the site's Origin upstream: if the CDN reflects it we know the
       browser can talk to it directly, which is the whole point of /api/probe */
    origin: siteOrigin,
  };
  if (referer) h.referer = referer;
  else {
    /* a couple of CDNs want a plausible origin referer */
    try {
      const host = new URL(url).hostname;
      if (host.endsWith('fmp.live')) h.referer = 'https://fmp.live/';
      if (host.endsWith('lacrima2000.com')) h.referer = 'https://www.goaldaddyth.com/';
    } catch (_) {}
  }
  return h;
}

async function probe(env, req) {
  const u = new URL(req.url);
  const target = u.searchParams.get('u');
  if (!target) return json({ ok: false, error: 'missing u' }, 400);

  let parsed;
  try {
    parsed = new URL(target);
  } catch (_) {
    return json({ ok: false, error: 'bad url' }, 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return json({ ok: false, error: 'bad scheme' }, 400);
  }

  const hosts = csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS);
  if (!hostAllowed(parsed.hostname, hosts)) {
    return json({ ok: false, error: 'host not allowed', host: parsed.hostname }, 403);
  }

  const cacheKey = new Request('https://kora-cache.internal/probe/' + encodeURIComponent(target));
  const cached = await caches.default.match(cacheKey);
  if (cached) return json(await cached.json(), 200, { 'x-kora-cache': 'hit' });

  const started = Date.now();
  let result;
  try {
    const res = await fetchT(target, { headers: upstreamHeaders(target, req, env), redirect: 'follow' }, 9000);
    const ct = res.headers.get('content-type') || '';
    const acao = res.headers.get('access-control-allow-origin') || '';
    let firstLine = '';
    if (res.body) {
      try {
        const reader = res.body.getReader();
        const { value } = await reader.read();
        if (value) firstLine = new TextDecoder().decode(value.slice(0, 64));
        reader.cancel().catch(() => {});
      } catch (_) {}
    }
    result = {
      ok: res.ok && (firstLine.includes('#EXTM3U') || ct.includes('mpegurl') || ct.includes('dash') || res.ok),
      status: res.status,
      contentType: ct,
      cors: acao === '*' || acao.includes(siteOriginHost(env)),
      kind: firstLine.includes('#EXTM3U') ? 'hls' : ct.includes('dash') ? 'dash' : 'unknown',
      ms: Date.now() - started,
    };
    /* a 403/404 is a real answer, keep it a moment; a success can cache longer */
    const ttl = result.ok ? 45 : 90;
    const body = new Response(JSON.stringify(result), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` },
    });
    await caches.default.put(cacheKey, body);
  } catch (e) {
    result = { ok: false, status: 0, error: String(e && e.message ? e.message : e), ms: Date.now() - started };
  }
  return json(result);
}

function rewritePlaylist(text, baseUrl, selfBase) {
  const abs = (ref) => {
    try {
      return new URL(ref, baseUrl).href;
    } catch (_) {
      return ref;
    }
  };
  const wrap = (ref) => `${selfBase}/api/stream?u=${encodeURIComponent(abs(ref))}`;

  const lines = text.split(/\r?\n/);
  const out = lines.map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) {
      /* rewrite URI="..." inside tags: EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA,
         EXT-X-I-FRAME-STREAM-INF, EXT-X-PART */
      return line.replace(/URI="([^"]+)"/g, (m, ref) => `URI="${wrap(ref)}"`);
    }
    return wrap(t);
  });
  return out.join('\n');
}

async function proxy(env, req, ctx) {
  const u = new URL(req.url);
  const target = u.searchParams.get('u');
  if (!target) return new Response('missing u', { status: 400 });

  let parsed;
  try {
    parsed = new URL(target);
  } catch (_) {
    return new Response('bad url', { status: 400 });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return new Response('bad scheme', { status: 400 });
  }

  const hosts = csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS);
  if (!hostAllowed(parsed.hostname, hosts)) {
    return new Response('host not allowed', { status: 403 });
  }

  const headers = upstreamHeaders(target, req, env);
  const range = req.headers.get('range');
  if (range) headers.range = range;

  let res;
  try {
    res = await fetchT(target, { headers, redirect: 'follow' }, 20000);
  } catch (e) {
    return new Response('upstream error: ' + (e && e.message ? e.message : e), { status: 502 });
  }

  if (!res.ok) {
    return new Response(await res.text().catch(() => ''), {
      status: res.status,
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
    });
  }

  const ct = res.headers.get('content-type') || '';
  const isPlaylist =
    ct.includes('mpegurl') ||
    /\.m3u8(\?|$)/i.test(target) ||
    ct.includes('dash+xml') ||
    /\.mpd(\?|$)/i.test(target);

  if (isPlaylist) {
    const text = await res.text();
    const selfBase = u.origin;
    const body = ct.includes('dash+xml') || /\.mpd(\?|$)/i.test(target)
      ? text.replace(/(media|initialization|sourceURL)="([^"]+)"/g, (m, attr, ref) => {
          const abs = new URL(ref, target).href;
          return `${attr}="${selfBase}/api/stream?u=${encodeURIComponent(abs)}"`;
        })
      : rewritePlaylist(text, target, selfBase);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': ct || 'application/vnd.apple.mpegurl',
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=2',
      },
    });
  }

  /* media segments: stream straight through */
  const outHeaders = new Headers(res.headers);
  outHeaders.set('access-control-allow-origin', '*');
  outHeaders.delete('set-cookie');
  outHeaders.delete('content-security-policy');
  outHeaders.delete('x-frame-options');
  return new Response(res.body, { status: res.status, headers: outHeaders });
}

/* ------------------------------------------------------------------ */
/* router                                                              */
/* ------------------------------------------------------------------ */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin') || '';
    const allowed = csv(env.ALLOWED_ORIGINS, []);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    /* --- CORS --- */
    let allowOrigin = '';
    if (allowed.length === 0) {
      allowOrigin = origin || '*';
    } else if (!origin) {
      allowOrigin = allowed[0]; // curl / same-origin server-side
    } else if (allowed.includes(origin.toLowerCase())) {
      allowOrigin = origin;
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'origin not allowed', origin }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    }

    const cors = {
      'access-control-allow-origin': allowOrigin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      vary: 'Origin',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }

    try {
      if (path === '/api/health') {
        return json(
          {
            ok: true,
            key: Boolean(env.RAPIDAPI_KEY),
            origins: allowed,
            streamHosts: csv(env.STREAM_HOSTS, DEFAULT_STREAM_HOSTS),
            ttl: Number(env.CACHE_TTL || 60),
            time: now(),
          },
          200,
          cors
        );
      }

      if (path === '/api/matches') {
        const res = await getMatches(env, ctx);
        const h = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) h.set(k, v);
        return new Response(res.body, { status: res.status, headers: h });
      }

      if (path === '/api/probe') {
        const res = await probe(env, request);
        const h = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) h.set(k, v);
        return new Response(res.body, { status: res.status, headers: h });
      }

      if (path === '/api/stream') {
        const res = await proxy(env, request, ctx);
        const h = new Headers(res.headers);
        for (const [k, v] of Object.entries(cors)) h.set(k, v);
        return new Response(res.body, { status: res.status, headers: h });
      }

      if (path === '/' || path === '') {
        return json(
          {
            ok: true,
            name: 'kora-live-worker',
            routes: ['/api/matches', '/api/probe?u=', '/api/stream?u=', '/api/health'],
          },
          200,
          cors
        );
      }

      return new Response('not found', { status: 404, headers: cors });
    } catch (e) {
      return json({ ok: false, error: String(e && e.message ? e.message : e) }, 500, cors);
    }
  },
};
