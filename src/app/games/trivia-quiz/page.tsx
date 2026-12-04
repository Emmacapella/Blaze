"use client";

import { useEffect, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

type Category = "Football" | "Music" | "Nigeria" | "World" | "Science" | "Movies";
interface Q { c: Category; q: string; a: string; w: [string, string, string]; }
interface RoundQ { c: Category; q: string; options: string[]; answer: number; }

const QUESTIONS_PER_ROUND = 15;
const SECONDS_PER_QUESTION = 10;
const REVEAL_MS = 1500;

// Built-in bank: 156 questions (26 per category), accurate and timeless —
// no answers that change with the news. V1 uses the standard score
// pipeline; the server cap (1500) bounds any fabricated score.
const BANK: Q[] = [
  // Football (26)
  { c: "Football", q: "Which country won the first FIFA World Cup in 1930?", a: "Uruguay", w: ["Brazil", "Argentina", "England"] },
  { c: "Football", q: "How many players does a football team have on the pitch at once?", a: "11", w: ["9", "10", "12"] },
  { c: "Football", q: "Which country has won the most FIFA World Cups?", a: "Brazil", w: ["Germany", "Argentina", "Italy"] },
  { c: "Football", q: "Which club has won the most UEFA Champions League titles?", a: "Real Madrid", w: ["Barcelona", "AC Milan", "Liverpool"] },
  { c: "Football", q: "How long is a standard football match, excluding extra time?", a: "90 minutes", w: ["80 minutes", "100 minutes", "120 minutes"] },
  { c: "Football", q: "What does the abbreviation 'GK' stand for in football?", a: "Goalkeeper", w: ["Goal kicker", "Ground keeper", "Game keeper"] },
  { c: "Football", q: "Cristiano Ronaldo is from which country?", a: "Portugal", w: ["Spain", "Brazil", "Italy"] },
  { c: "Football", q: "Lionel Messi is from which country?", a: "Argentina", w: ["Uruguay", "Chile", "Colombia"] },
  { c: "Football", q: "Which country invented modern football (soccer)?", a: "England", w: ["Scotland", "France", "Netherlands"] },
  { c: "Football", q: "What colour card means a player is sent off?", a: "Red", w: ["Yellow", "Blue", "Green"] },
  { c: "Football", q: "How many points does a team get for a win in most leagues?", a: "3", w: ["1", "2", "4"] },
  { c: "Football", q: "Which African country was the first to reach a World Cup quarter-final in 1990?", a: "Cameroon", w: ["Nigeria", "Ghana", "Senegal"] },
  { c: "Football", q: "The World Cup is held every how many years?", a: "4 years", w: ["2 years", "3 years", "5 years"] },
  { c: "Football", q: "Which position wears a different coloured jersey and can use their hands in the box?", a: "Goalkeeper", w: ["Striker", "Defender", "Midfielder"] },
  { c: "Football", q: "What is it called when a player scores three goals in one match?", a: "A hat-trick", w: ["A brace", "A treble shot", "A hat trick pass"] },
  { c: "Football", q: "Which Nigerian club is nicknamed 'The People's Elephant'?", a: "Enyimba", w: ["Kano Pillars", "Rangers", "Shooting Stars"] },
  { c: "Football", q: "Nigeria won Olympic football gold in which year?", a: "1996", w: ["1992", "2000", "2004"] },
  { c: "Football", q: "What is the name of the trophy awarded to the Premier League champions' top scorer?", a: "Golden Boot", w: ["Golden Ball", "Golden Glove", "Golden Star"] },
  { c: "Football", q: "A penalty kick is taken from how many yards from goal?", a: "12 yards", w: ["6 yards", "10 yards", "18 yards"] },
  { c: "Football", q: "Which country hosted the first World Cup held in Africa, in 2010?", a: "South Africa", w: ["Nigeria", "Morocco", "Egypt"] },
  { c: "Football", q: "What does 'VAR' stand for in football?", a: "Video Assistant Referee", w: ["Video Action Replay", "Virtual Assistant Referee", "Video Area Review"] },
  { c: "Football", q: "Which player is famously nicknamed 'CR7'?", a: "Cristiano Ronaldo", w: ["Ronaldinho", "Ronaldo Nazário", "Cristiano Santos"] },
  { c: "Football", q: "How many substitutes is a team normally allowed to name on the bench in the Premier League era of 2022 onwards?", a: "9", w: ["5", "7", "11"] },
  { c: "Football", q: "Which German club is based in Munich?", a: "Bayern Munich", w: ["Borussia Dortmund", "Hamburger SV", "Schalke 04"] },
  { c: "Football", q: "The Africa Cup of Nations is organised by which body?", a: "CAF", w: ["FIFA", "UEFA", "CONCACAF"] },
  { c: "Football", q: "What shape is a standard football pitch?", a: "Rectangle", w: ["Square", "Oval", "Circle"] },
  // Music (26)
  { c: "Music", q: "How many notes are in a musical octave?", a: "8", w: ["6", "7", "12"] },
  { c: "Music", q: "Which instrument has 88 keys?", a: "Piano", w: ["Guitar", "Violin", "Flute"] },
  { c: "Music", q: "Fela Kuti pioneered which music genre?", a: "Afrobeat", w: ["Highlife", "Juju", "Fuji"] },
  { c: "Music", q: "How many strings does a standard guitar have?", a: "6", w: ["4", "5", "7"] },
  { c: "Music", q: "Who is known as the 'King of Pop'?", a: "Michael Jackson", w: ["Elvis Presley", "Prince", "James Brown"] },
  { c: "Music", q: "Which Nigerian artist recorded the song 'African Queen'?", a: "2Face Idibia (2Baba)", w: ["D'banj", "P-Square", "Wizkid"] },
  { c: "Music", q: "A group of four singers is called a what?", a: "Quartet", w: ["Trio", "Duet", "Choir"] },
  { c: "Music", q: "Which instrument is played by blowing air across a mouthpiece and has keys along its body?", a: "Flute", w: ["Trumpet", "Clarinet", "Oboe"] },
  { c: "Music", q: "Ludwig van Beethoven was a composer from which country?", a: "Germany", w: ["Austria", "France", "Italy"] },
  { c: "Music", q: "What does a metronome help a musician keep?", a: "Tempo (beat)", w: ["Pitch", "Volume", "Rhythm section"] },
  { c: "Music", q: "Which singer is known as the 'Queen of Pop'?", a: "Madonna", w: ["Beyoncé", "Whitney Houston", "Mariah Carey"] },
  { c: "Music", q: "Reggae music originated in which country?", a: "Jamaica", w: ["Trinidad", "Nigeria", "USA"] },
  { c: "Music", q: "Bob Marley was the lead singer of which band?", a: "The Wailers", w: ["The Drifters", "The Temptations", "The Isley Brothers"] },
  { c: "Music", q: "How many lines are on a standard musical staff?", a: "5", w: ["4", "6", "7"] },
  { c: "Music", q: "Which Nigerian highlife legend sang 'Sweet Mother'?", a: "Prince Nico Mbarga", w: ["Osita Osadebe", "Oliver De Coque", "Ebenezer Obey"] },
  { c: "Music", q: "The saxophone belongs to which instrument family?", a: "Woodwind", w: ["Brass", "Strings", "Percussion"] },
  { c: "Music", q: "Which of these is a percussion instrument?", a: "Drum", w: ["Viola", "Harp", "Cello"] },
  { c: "Music", q: "'Do-Re-Mi' are the first three notes of which scale system?", a: "Solfège (major scale)", w: ["Pentatonic scale", "Blues scale", "Chromatic scale"] },
  { c: "Music", q: "Who composed the famous 'Four Seasons' violin concertos?", a: "Antonio Vivaldi", w: ["Johann Sebastian Bach", "Wolfgang Amadeus Mozart", "George Frideric Handel"] },
  { c: "Music", q: "A singer who sings the lowest male vocal range is called a what?", a: "Bass", w: ["Tenor", "Baritone", "Alto"] },
  { c: "Music", q: "Which city is widely considered the birthplace of jazz?", a: "New Orleans", w: ["New York", "Chicago", "Memphis"] },
  { c: "Music", q: "The talking drum is traditional to which Nigerian people?", a: "Yoruba", w: ["Hausa", "Igbo", "Ijaw"] },
  { c: "Music", q: "How many musicians play in a duet?", a: "2", w: ["1", "3", "4"] },
  { c: "Music", q: "Which Beatles song begins 'Yesterday, all my troubles seemed so far away'?", a: "Yesterday", w: ["Let It Be", "Hey Jude", "Imagine"] },
  { c: "Music", q: "What is the main language of opera's traditional repertoire, along with German and French?", a: "Italian", w: ["Spanish", "Russian", "Latin only"] },
  { c: "Music", q: "An 'a cappella' performance is singing without what?", a: "Instrumental accompaniment", w: ["A microphone", "An audience", "Lyrics"] },
  // Nigeria (26)
  { c: "Nigeria", q: "What is the capital of Nigeria?", a: "Abuja", w: ["Lagos", "Kano", "Ibadan"] },
  { c: "Nigeria", q: "Nigeria gained independence from Britain in which year?", a: "1960", w: ["1957", "1963", "1970"] },
  { c: "Nigeria", q: "How many states does Nigeria have, plus the FCT?", a: "36 states", w: ["30 states", "21 states", "48 states"] },
  { c: "Nigeria", q: "What is Nigeria's currency?", a: "Naira", w: ["Cedi", "Rand", "Shilling"] },
  { c: "Nigeria", q: "Which is Nigeria's longest river?", a: "River Niger", w: ["River Benue", "River Kaduna", "River Cross"] },
  { c: "Nigeria", q: "Lagos was Nigeria's capital until which year?", a: "1991", w: ["1976", "1985", "1999"] },
  { c: "Nigeria", q: "What are the colours of the Nigerian flag?", a: "Green, white and green", w: ["Green, white and red", "Blue, white and green", "Green, gold and green"] },
  { c: "Nigeria", q: "Who wrote the novel 'Things Fall Apart'?", a: "Chinua Achebe", w: ["Wole Soyinka", "Chimamanda Ngozi Adichie", "Ben Okri"] },
  { c: "Nigeria", q: "Wole Soyinka won the Nobel Prize in which category?", a: "Literature", w: ["Peace", "Physics", "Economics"] },
  { c: "Nigeria", q: "Which Nigerian city is famous for its ancient bronze artworks and a historic kingdom?", a: "Benin City", w: ["Ile-Ife", "Jos", "Enugu"] },
  { c: "Nigeria", q: "Nigeria's national football team is nicknamed what?", a: "Super Eagles", w: ["Black Stars", "Indomitable Lions", "Bafana Bafana"] },
  { c: "Nigeria", q: "What is the main official language of Nigeria?", a: "English", w: ["Hausa", "Yoruba", "Igbo"] },
  { c: "Nigeria", q: "Which ocean borders Nigeria to the south?", a: "Atlantic Ocean", w: ["Indian Ocean", "Pacific Ocean", "Red Sea"] },
  { c: "Nigeria", q: "Jollof rice is a beloved dish across West Africa. Nigeria's version is famously served at what gatherings?", a: "Parties (owambe)", w: ["Funerals only", "Board meetings", "School exams"] },
  { c: "Nigeria", q: "The city of Kano is in which part of Nigeria?", a: "North", w: ["South", "East", "West coast"] },
  { c: "Nigeria", q: "Which Nigerian festival in Osun State honours a river goddess?", a: "Osun-Osogbo Festival", w: ["Durbar Festival", "Eyo Festival", "Argungu Festival"] },
  { c: "Nigeria", q: "Nollywood refers to Nigeria's what industry?", a: "Film industry", w: ["Music industry", "Fashion industry", "Tech industry"] },
  { c: "Nigeria", q: "What does the eagle on Nigeria's coat of arms represent?", a: "Strength", w: ["Peace", "Unity", "Faith"] },
  { c: "Nigeria", q: "Which state is home to the Yankari Game Reserve?", a: "Bauchi State", w: ["Plateau State", "Cross River State", "Oyo State"] },
  { c: "Nigeria", q: "The Argungu Festival in Kebbi State is famous for what competition?", a: "Fishing", w: ["Wrestling", "Horse racing", "Canoe painting"] },
  { c: "Nigeria", q: "Nigeria is the most populous country on which continent?", a: "Africa", w: ["Asia", "Europe", "South America"] },
  { c: "Nigeria", q: "Which Nigerian author wrote 'Purple Hibiscus'?", a: "Chimamanda Ngozi Adichie", w: ["Chinua Achebe", "Buchi Emecheta", "Sefi Atta"] },
  { c: "Nigeria", q: "What is the name of the harmattan season's dry wind that blows from the Sahara?", a: "North-east trade wind", w: ["Monsoon", "Sirocco sea breeze", "Ocean breeze"] },
  { c: "Nigeria", q: "Obudu Mountain Resort is in which state?", a: "Cross River State", w: ["Taraba State", "Enugu State", "Delta State"] },
  { c: "Nigeria", q: "The Nigerian motto is 'Unity and Faith, Peace and…' what?", a: "Progress", w: ["Prosperity", "Power", "Pride"] },
  { c: "Nigeria", q: "Which river joins the Niger at Lokoja?", a: "River Benue", w: ["River Kaduna", "River Sokoto", "River Gongola"] },
  // World (26)
  { c: "World", q: "What is the capital of France?", a: "Paris", w: ["Lyon", "Marseille", "Nice"] },
  { c: "World", q: "Which is the largest continent by land area?", a: "Asia", w: ["Africa", "North America", "Europe"] },
  { c: "World", q: "What is the capital of Japan?", a: "Tokyo", w: ["Kyoto", "Osaka", "Nagoya"] },
  { c: "World", q: "Which ocean is the largest?", a: "Pacific Ocean", w: ["Atlantic Ocean", "Indian Ocean", "Arctic Ocean"] },
  { c: "World", q: "The Great Wall is in which country?", a: "China", w: ["Japan", "Mongolia", "South Korea"] },
  { c: "World", q: "What is the capital of Canada?", a: "Ottawa", w: ["Toronto", "Vancouver", "Montreal"] },
  { c: "World", q: "Mount Everest lies on the border of Nepal and which other country/region?", a: "China (Tibet)", w: ["India", "Bhutan", "Pakistan"] },
  { c: "World", q: "Which country is home to the kangaroo?", a: "Australia", w: ["New Zealand", "South Africa", "Brazil"] },
  { c: "World", q: "What is the longest river in the world, by most measurements?", a: "The Nile", w: ["The Amazon", "The Yangtze", "The Mississippi"] },
  { c: "World", q: "Which desert is the largest hot desert in the world?", a: "Sahara", w: ["Gobi", "Kalahari", "Arabian"] },
  { c: "World", q: "What is the capital of Egypt?", a: "Cairo", w: ["Alexandria", "Giza", "Luxor"] },
  { c: "World", q: "The Eiffel Tower was completed for a world's fair in which century?", a: "19th century (1889)", w: ["18th century", "20th century", "17th century"] },
  { c: "World", q: "Which country has the city of Venice, famous for its canals?", a: "Italy", w: ["Spain", "Greece", "Croatia"] },
  { c: "World", q: "What is the smallest continent by land area?", a: "Australia (Oceania)", w: ["Europe", "Antarctica", "South America"] },
  { c: "World", q: "Which language is primarily spoken in Brazil?", a: "Portuguese", w: ["Spanish", "French", "Italian"] },
  { c: "World", q: "The currency of the United Kingdom is the what?", a: "Pound sterling", w: ["Euro", "Dollar", "Franc"] },
  { c: "World", q: "Which US state is the Grand Canyon in?", a: "Arizona", w: ["Nevada", "Utah", "Colorado"] },
  { c: "World", q: "What is the capital of South Africa's legislative branch (where Parliament sits)?", a: "Cape Town", w: ["Pretoria", "Johannesburg", "Durban"] },
  { c: "World", q: "Iceland is an island country in which ocean?", a: "North Atlantic Ocean", w: ["Pacific Ocean", "Indian Ocean", "Southern Ocean"] },
  { c: "World", q: "Which country invented paper?", a: "China", w: ["Egypt", "Greece", "India"] },
  { c: "World", q: "The Taj Mahal is in which Indian city?", a: "Agra", w: ["Delhi", "Jaipur", "Mumbai"] },
  { c: "World", q: "How many continents are there on Earth, by the most common model?", a: "7", w: ["5", "6", "8"] },
  { c: "World", q: "Which European country is shaped like a boot?", a: "Italy", w: ["Spain", "Portugal", "Greece"] },
  { c: "World", q: "What is the capital of Australia?", a: "Canberra", w: ["Sydney", "Melbourne", "Perth"] },
  { c: "World", q: "The Amazon rainforest is mostly in which country?", a: "Brazil", w: ["Peru", "Colombia", "Venezuela"] },
  { c: "World", q: "Which sea separates Europe and Africa?", a: "Mediterranean Sea", w: ["Red Sea", "Black Sea", "Caspian Sea"] },
  // Science (26)
  { c: "Science", q: "What is the chemical symbol for water?", a: "H₂O", w: ["CO₂", "O₂", "H₂"] },
  { c: "Science", q: "How many legs does a spider have?", a: "8", w: ["6", "10", "4"] },
  { c: "Science", q: "What planet is known as the Red Planet?", a: "Mars", w: ["Venus", "Jupiter", "Mercury"] },
  { c: "Science", q: "What force keeps us on the ground?", a: "Gravity", w: ["Magnetism", "Friction", "Inertia"] },
  { c: "Science", q: "What is the centre of an atom called?", a: "Nucleus", w: ["Electron", "Proton ring", "Cell"] },
  { c: "Science", q: "Humans and chimpanzees share roughly what percentage of DNA?", a: "About 98–99%", w: ["About 50%", "About 75%", "About 25%"] },
  { c: "Science", q: "What gas do plants absorb for photosynthesis?", a: "Carbon dioxide", w: ["Oxygen", "Nitrogen", "Hydrogen"] },
  { c: "Science", q: "How many bones are in the adult human body?", a: "206", w: ["186", "226", "306"] },
  { c: "Science", q: "What is the fastest land animal?", a: "Cheetah", w: ["Lion", "Horse", "Gazelle"] },
  { c: "Science", q: "At what temperature Celsius does water boil at sea level?", a: "100°C", w: ["90°C", "80°C", "120°C"] },
  { c: "Science", q: "Which organ pumps blood around the human body?", a: "Heart", w: ["Liver", "Lung", "Kidney"] },
  { c: "Science", q: "What is the largest planet in our solar system?", a: "Jupiter", w: ["Saturn", "Neptune", "Earth"] },
  { c: "Science", q: "Light travels at approximately what speed in a vacuum?", a: "300,000 km per second", w: ["300 km per second", "3,000 km per second", "30,000 km per second"] },
  { c: "Science", q: "What do bees collect from flowers to make honey?", a: "Nectar", w: ["Pollen only", "Sap", "Dew"] },
  { c: "Science", q: "Which part of the cell contains DNA in animals and plants?", a: "Nucleus", w: ["Ribosome", "Cell wall", "Vacuole"] },
  { c: "Science", q: "What is the chemical symbol for gold?", a: "Au", w: ["Ag", "Gd", "Go"] },
  { c: "Science", q: "How many sides does a hexagon have?", a: "6", w: ["5", "7", "8"] },
  { c: "Science", q: "Which blood cells carry oxygen?", a: "Red blood cells", w: ["White blood cells", "Platelets", "Plasma cells"] },
  { c: "Science", q: "The Earth revolves around the Sun in about how long?", a: "365¼ days", w: ["30 days", "365 hours", "12 weeks"] },
  { c: "Science", q: "What is a baby frog called?", a: "Tadpole", w: ["Froglet only at birth", "Polly", "Cub"] },
  { c: "Science", q: "Which sense is the tongue mainly used for?", a: "Taste", w: ["Smell", "Hearing", "Balance"] },
  { c: "Science", q: "What is the main gas in the air we breathe?", a: "Nitrogen", w: ["Oxygen", "Carbon dioxide", "Argon"] },
  { c: "Science", q: "Sound travels fastest through which of these?", a: "Solids", w: ["Liquids", "Gases", "Vacuum"] },
  { c: "Science", q: "What is the process by which plants make food using sunlight?", a: "Photosynthesis", w: ["Respiration", "Fermentation", "Transpiration"] },
  { c: "Science", q: "Which vitamin does sunlight help the human skin produce?", a: "Vitamin D", w: ["Vitamin A", "Vitamin B12", "Vitamin C"] },
  { c: "Science", q: "A triangle with all sides equal is called what?", a: "Equilateral", w: ["Isosceles", "Scalene", "Right-angled"] },
  // Movies (26)
  { c: "Movies", q: "Which film features a ship called the Titanic sinking after hitting an iceberg?", a: "Titanic", w: ["Poseidon", "The Perfect Storm", "Life of Pi"] },
  { c: "Movies", q: "Who plays Jack in the 1997 film 'Titanic'?", a: "Leonardo DiCaprio", w: ["Brad Pitt", "Tom Cruise", "Matt Damon"] },
  { c: "Movies", q: "In 'The Lion King', what is the young lion's name?", a: "Simba", w: ["Nala", "Mufasa", "Scar"] },
  { c: "Movies", q: "Which movie series features a wizard school called Hogwarts?", a: "Harry Potter", w: ["The Lord of the Rings", "Percy Jackson", "Narnia"] },
  { c: "Movies", q: "What is the name of the cowboy toy in 'Toy Story'?", a: "Woody", w: ["Buzz", "Jessie", "Rex"] },
  { c: "Movies", q: "Which superhero is also known as Bruce Wayne?", a: "Batman", w: ["Superman", "Spider-Man", "Iron Man"] },
  { c: "Movies", q: "Spider-Man's real name is what?", a: "Peter Parker", w: ["Clark Kent", "Tony Stark", "Steve Rogers"] },
  { c: "Movies", q: "Which film is about a clownfish father searching for his son Nemo?", a: "Finding Nemo", w: ["Shark Tale", "The Little Mermaid", "Moana"] },
  { c: "Movies", q: "In 'Frozen', which sister has ice powers?", a: "Elsa", w: ["Anna", "Both sisters", "Neither sister"] },
  { c: "Movies", q: "Which actor plays Jack Sparrow in 'Pirates of the Caribbean'?", a: "Johnny Depp", w: ["Orlando Bloom", "Geoffrey Rush", "Javier Bardem"] },
  { c: "Movies", q: "The 'Avengers' are a team from which comic universe on screen?", a: "Marvel", w: ["DC only", "Dark Horse", "Image"] },
  { c: "Movies", q: "Which classic film features the line 'May the Force be with you'?", a: "Star Wars", w: ["Star Trek", "Avatar", "Dune"] },
  { c: "Movies", q: "What kind of animal is Shrek's best friend?", a: "A donkey", w: ["A dragon", "A cat", "A pig"] },
  { c: "Movies", q: "Which Nigerian film industry is one of the largest in the world by number of films?", a: "Nollywood", w: ["Bollywood", "Hollywood", "Ghollywood"] },
  { c: "Movies", q: "In 'Black Panther', what is the fictional African nation called?", a: "Wakanda", w: ["Zamunda", "Genovia", "Elbonia"] },
  { c: "Movies", q: "Who directed 'Jaws', 'E.T.' and 'Jurassic Park'?", a: "Steven Spielberg", w: ["James Cameron", "Ridley Scott", "Tim Burton"] },
  { c: "Movies", q: "Which animated film is about emotions inside a young girl's mind?", a: "Inside Out", w: ["Soul", "Up", "Coco"] },
  { c: "Movies", q: "What is the name of the snowman in 'Frozen'?", a: "Olaf", w: ["Sven", "Kristoff", "Hans"] },
  { c: "Movies", q: "Which film series features dinosaurs cloned in a theme park?", a: "Jurassic Park", w: ["King Kong", "Godzilla", "Planet of the Apes"] },
  { c: "Movies", q: "In 'Home Alone', what is the boy's first name?", a: "Kevin", w: ["Harry", "Buzz", "Jeff"] },
  { c: "Movies", q: "Which superhero carries a shield with a star on it?", a: "Captain America", w: ["Thor", "Hulk", "Hawkeye"] },
  { c: "Movies", q: "The film 'Coco' is set during which Mexican festival?", a: "Day of the Dead", w: ["Cinco de Mayo", "Carnival", "Las Posadas"] },
  { c: "Movies", q: "Which spy character is also known as 007?", a: "James Bond", w: ["Ethan Hunt", "Jason Bourne", "Jack Ryan"] },
  { c: "Movies", q: "What colour pill does Neo take in 'The Matrix'?", a: "Red pill", w: ["Blue pill", "Green pill", "Yellow pill"] },
  { c: "Movies", q: "Which film is about a rat who loves to cook in Paris?", a: "Ratatouille", w: ["Flushed Away", "Stuart Little", "Paddington"] },
  { c: "Movies", q: "In 'Moana', Moana sets sail across which ocean?", a: "Pacific Ocean", w: ["Atlantic Ocean", "Indian Ocean", "Arctic Ocean"] },
];

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildRound(): RoundQ[] {
  return shuffle(BANK).slice(0, QUESTIONS_PER_ROUND).map((item) => {
    const options = shuffle([item.a, ...item.w]);
    return { c: item.c, q: item.q, options, answer: options.indexOf(item.a) };
  });
}

type Phase = "intro" | "playing" | "done";
interface SaveState { status: "idle" | "saving" | "saved" | "guest" | "error"; tokens?: number; message?: string; }

const CAT_COLORS: Record<Category, string> = {
  Football: "#22c55e", Music: "#e879f9", Nigeria: "#4ade80", World: "#38bdf8", Science: "#facc15", Movies: "#fb7185",
};

export default function TriviaQuizPage() {
  const [phase, setPhase] = useState<Phase>("intro");
  const [round, setRound] = useState<RoundQ[]>([]);
  const [idx, setIdx] = useState(0);
  const [score, setScore] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [timeLeft, setTimeLeft] = useState(SECONDS_PER_QUESTION);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  const submitted = useRef(false);
  const sessionIdRef = useRef<string | null>(null);
  const sessionPromiseRef = useRef<Promise<void> | null>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scoreRef = useRef(0);
  const correctRef = useRef(0);

  useEffect(() => {
    setMounted(true);
    setBest(Number(localStorage.getItem("blaze_best_trivia") ?? 0));
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
    return () => { if (advanceTimer.current) clearTimeout(advanceTimer.current); };
  }, []);

  // Open a fresh server session for this round (Security Review C4).
  // Any previous id is discarded first — sessions never overlap. Guests
  // never bank scores, so they need no session. The round plays
  // immediately; the id is awaited at submit time. A failed start
  // (including SESSION_OVERLAP) leaves the id null and the submit path
  // reports a friendly message if the server requires a session.
  function beginSession() {
    sessionIdRef.current = null;
    const token = localStorage.getItem("blaze_token");
    if (!token) { sessionPromiseRef.current = null; return; }
    sessionPromiseRef.current = (async () => {
      try {
        const r = await fetch("/api/games/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "trivia_quiz" }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.sessionId) sessionIdRef.current = d.sessionId;
        else sessionIdRef.current = null;
      } catch {
        sessionIdRef.current = null;
      }
    })();
  }

  function start() {
    beginSession();
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    setRound(buildRound());
    setIdx(0); setScore(0); setCorrect(0);
    scoreRef.current = 0; correctRef.current = 0;
    setSelected(null); setRevealed(false); setTimeLeft(SECONDS_PER_QUESTION);
    submitted.current = false;
    setSave({ status: "idle" });
    setPhase("playing");
  }

  function reveal(choice: number | null) {
    if (revealed || phase !== "playing") return;
    const cur = round[idx];
    if (!cur) return;
    setSelected(choice);
    setRevealed(true);
    if (choice === cur.answer) {
      scoreRef.current += 100; correctRef.current += 1;
      setScore(scoreRef.current); setCorrect(correctRef.current);
    }
    advanceTimer.current = setTimeout(() => {
      if (idx + 1 >= QUESTIONS_PER_ROUND) { finish(); }
      else { setIdx(idx + 1); setSelected(null); setRevealed(false); setTimeLeft(SECONDS_PER_QUESTION); }
    }, REVEAL_MS);
  }

  // Per-question countdown — pauses while the correct answer is revealed.
  useEffect(() => {
    if (phase !== "playing" || revealed) return;
    setTimeLeft(SECONDS_PER_QUESTION);
    const started = Date.now();
    const t = setInterval(() => {
      const left = SECONDS_PER_QUESTION - (Date.now() - started) / 1000;
      if (left <= 0) { clearInterval(t); setTimeLeft(0); reveal(null); }
      else setTimeLeft(left);
    }, 50);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, idx, revealed, round]);

  async function finish() {
    const finalScore = scoreRef.current;
    setPhase("done");
    if (finalScore > best) { setBest(finalScore); localStorage.setItem("blaze_best_trivia", String(finalScore)); }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    // Resolve this round's session id, then clear it BEFORE sending: the
    // first well-formed submit consumes the session, accepted or not, and
    // a submit is never retried with the same id.
    let sessionId: string | null = sessionIdRef.current;
    if (!sessionId && sessionPromiseRef.current) {
      await sessionPromiseRef.current;
      sessionId = sessionIdRef.current;
    }
    sessionIdRef.current = null;
    sessionPromiseRef.current = null;
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "trivia_quiz", score: Math.max(0, finalScore), ...(sessionId ? { sessionId } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const raw = String(d?.error ?? d?.code ?? "");
        // Session problems get a friendly line, never a raw code; the id
        // is already discarded, so the next round starts clean.
        if (raw.includes("SESSION_REQUIRED") || raw.includes("SESSION_INVALID") || raw.includes("SESSION_OVERLAP") || raw.includes("SESSION_EXPIRED")) {
          throw new Error("We couldn't verify that round, so it wasn't counted. Your next round will start fresh.");
        }
        throw new Error(raw || "Could not save");
      }
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      // Human copy only — never echo raw server text (it can carry
      // internal mechanics) to the player.
      const raw = e instanceof Error ? e.message : "";
      const friendly = raw.includes("couldn't verify that round")
        ? raw
        : /wait|soon|seconds|too fast/i.test(raw)
        ? "You're starting rounds a little too quickly — wait a moment, then play again."
        : /suspend|flag/i.test(raw)
          ? "This account can't earn tokens right now. Please contact support if you think this is a mistake."
          : "Please check your connection and play another round.";
      setSave({ status: "error", message: friendly });
    }
  }

  const cur = round[idx];
  const accuracy = phase === "done" ? Math.round((correct / QUESTIONS_PER_ROUND) * 100) : 0;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .opt-btn{border:2px solid #44403c;border-radius:14px;padding:15px 16px;min-height:54px;font-size:16px;font-weight:800;color:#fafaf9;background:#292524;cursor:pointer;width:100%;text-align:left;overflow-wrap:anywhere}
        .opt-btn:active{transform:scale(.98)}
        button:focus-visible, a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
          {balance === null ? "🪙 —" : `🪙 ${balance} pts`}
        </div>
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🧠</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Trivia Quiz</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>15 questions, 10 seconds each. Correct: <b>+100</b>, wrong: +0 — no penalties. 15 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>Loading game…</div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Questions from <b style={{ color: "#fafaf9" }}>Football, Music, Nigeria, World, Science and Movies</b> — shuffled fresh every round.
            You have <b style={{ color: "#fafaf9" }}>10 seconds</b> per question. Wrong answers and timeouts score 0 and never cost you anything.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button onClick={start} aria-label="Start round" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start round</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank points from your scores.</p>}
        </div>
      )}

      {mounted && phase === "playing" && cur && (
        <div style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 800, fontSize: 15 }}>
            <span>Question {idx + 1} of {QUESTIONS_PER_ROUND}</span>
            <span style={{ color: "#fb923c" }}>Score {score}</span>
            <span style={{ color: timeLeft <= 3 && !revealed ? "#f87171" : "#fafaf9" }}>⏱ {revealed ? "—" : `${Math.ceil(timeLeft)}s`}</span>
          </div>
          <div style={{ height: 8, background: "#292524", borderRadius: 99, marginTop: 8, overflow: "hidden" }} aria-label={`Progress: question ${idx + 1} of ${QUESTIONS_PER_ROUND}`}>
            <div style={{ height: "100%", width: `${((idx + (revealed ? 1 : 0)) / QUESTIONS_PER_ROUND) * 100}%`, background: "#f97316", transition: "width .2s" }} />
          </div>
          <div style={{ height: 6, background: "#292524", borderRadius: 99, marginTop: 6, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${(timeLeft / SECONDS_PER_QUESTION) * 100}%`, background: timeLeft <= 3 ? "#ef4444" : "#facc15", transition: "width .05s linear" }} />
          </div>

          <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 20, padding: "22px 18px", marginTop: 16 }}>
            <span style={{ display: "inline-block", background: CAT_COLORS[cur.c], color: "#0c0a09", fontWeight: 900, fontSize: 12.5, letterSpacing: 0.5, padding: "5px 12px", borderRadius: 999, textTransform: "uppercase" }}>{cur.c}</span>
            <div style={{ fontSize: 21, fontWeight: 800, lineHeight: 1.4, marginTop: 14, overflowWrap: "anywhere" }}>{cur.q}</div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 10, marginTop: 14 }}>
            {cur.options.map((opt, i) => {
              let bg = "#292524", border = "#44403c", suffix = "";
              if (revealed && i === cur.answer) { bg = "#14532d"; border = "#22c55e"; suffix = " ✓"; }
              else if (revealed && i === selected) { bg = "#450a0a"; border = "#ef4444"; suffix = " ✗"; }
              return (
                <button key={`${idx}-${i}`} className="opt-btn" style={{ background: bg, borderColor: border }} disabled={revealed}
                  onClick={() => reveal(i)} aria-label={`Answer: ${opt}`}>
                  {String.fromCharCode(65 + i)}. {opt}{suffix}
                </button>
              );
            })}
          </div>
          <div aria-live="polite" style={{ minHeight: 24, lineHeight: 1.35, overflowWrap: "anywhere", textAlign: "center", marginTop: 10, fontWeight: 800, color: revealed ? (selected === cur.answer ? "#4ade80" : "#f87171") : "transparent" }}>
            {revealed ? (selected === cur.answer ? "✓ Correct! +100" : selected === null ? `⏱ Time up! Correct answer: ${cur.options[cur.answer]}` : `✗ Not quite — correct answer: ${cur.options[cur.answer]}`) : "·"}
          </div>
        </div>
      )}

      {mounted && phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Correct <b style={{ color: "#fafaf9" }}>{correct}/{QUESTIONS_PER_ROUND}</b></span>
            <span>Accuracy <b style={{ color: "#fafaf9" }}>{accuracy}%</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}>You played as a guest, so this score wasn't banked. <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to earn points.</span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>Score couldn't be saved: {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", alignItems: "center", flexWrap: "wrap", marginTop: 18 }}>
            <button onClick={start} aria-label="Play again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Trivia Quiz" score={score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="trivia_quiz" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
