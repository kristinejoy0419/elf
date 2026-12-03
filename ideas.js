// Things most homes already have, which classic elf setups use again and again.
// They show as tap-to-toggle chips under "What do you have handy?".
window.ELF_COMMON_PROPS = [
  "Toilet paper", "Tape", "String or yarn", "Paper & crayons", "Books", "Stuffed animals",
  "Toy cars", "LEGO bricks", "Mini marshmallows", "Cereal", "Flour or sugar", "Bowls & cups",
  "Cotton balls", "Sticky notes", "Candy canes", "Christmas ornaments", "Socks", "Dish towel"
];

// Built-in idea library. Each idea lists the props it needs (matched loosely against what
// you have), the interests it suits, and rough setup time. Every prop here is in the list above.
window.ELF_IDEAS = [
  { id: "tp-snowball-fight", title: "Snowball fight", needs: ["toilet paper"], tags: ["silly"], minutes: 5,
    steps: ["Scrunch toilet paper into little snowballs", "Pile them around the elf like it's mid-throw"] },
  { id: "tp-tree", title: "Elf TP'd the tree", needs: ["toilet paper"], tags: ["silly", "messy"], minutes: 10,
    steps: ["Drape toilet paper loosely over the Christmas tree", "Leave the elf hanging from a branch with the roll"] },
  { id: "tp-mummy", title: "Mummy wrap", needs: ["toilet paper", "stuffed animal"], tags: ["silly", "animals"], minutes: 10,
    steps: ["Wrap a stuffed animal in toilet paper", "Elf holds the end of the roll, looking guilty"] },
  { id: "zipline", title: "Elf zipline", needs: ["string"], tags: ["superheroes"], minutes: 10,
    steps: ["Tie string tight between two chairs or shelves", "Hang the elf from it mid-ride"] },
  { id: "marshmallow-bath", title: "Marshmallow bubble bath", needs: ["bowl", "marshmallow"], tags: ["baking"], minutes: 5,
    steps: ["Fill a bowl with mini marshmallows", "Elf relaxes in it with a toothbrush 'back scrubber'"] },
  { id: "cocoa-party", title: "Hot cocoa party", needs: ["cup", "marshmallow"], tags: ["baking", "animals"], minutes: 5,
    steps: ["Set out a few cups with marshmallows on top", "Elf 'serves' stuffed-animal guests"] },
  { id: "flour-angel", title: "Snow angel", needs: ["flour"], tags: ["baking", "messy"], minutes: 5,
    steps: ["Sprinkle flour or sugar on a tray", "Press the elf in to make a snow angel and leave it lying there"] },
  { id: "cereal-sled", title: "Cereal box sledding", needs: ["cereal"], tags: ["silly"], minutes: 10,
    steps: ["Spill a 'snow' trail of cereal down a counter or stairs", "Elf rides the box lid like a sled"] },
  { id: "plush-sleepover", title: "Stuffed-animal sleepover", needs: ["stuffed animal"], tags: ["animals"], minutes: 5,
    steps: ["Line up plush toys under a dish towel or washcloth blanket", "Elf in the middle reading them a story"] },
  { id: "book-fort", title: "Book fort", needs: ["book"], tags: ["hiding"], minutes: 10,
    steps: ["Stack books into walls and a roof", "Elf peeks out with a 'no grown-ups' sign"] },
  { id: "lego-jail", title: "Elf in LEGO jail", needs: ["lego"], tags: ["lego", "silly"], minutes: 15,
    steps: ["Build a little LEGO cell around the elf", "Add a sign: 'Caught eating cookies'"] },
  { id: "lego-tree", title: "LEGO Christmas tree", needs: ["lego"], tags: ["lego"], minutes: 20,
    steps: ["Stack green bricks into a tree shape", "Elf tops it like a star"] },
  { id: "car-race", title: "Toy car race", needs: ["toy car", "tape"], tags: ["cars"], minutes: 10,
    steps: ["Tape a start line and lanes on the floor", "Elf rides the lead car past the finish"] },
  { id: "sticky-hello", title: "Sticky note surprise", needs: ["sticky note"], tags: ["drawing"], minutes: 10,
    steps: ["Stick notes on a door or fridge to spell HI", "Elf hangs from the last one with a pen"] },
  { id: "cotton-snowman", title: "Cotton ball snowman", needs: ["cotton ball", "tape"], tags: ["drawing"], minutes: 10,
    steps: ["Tape cotton balls into a snowman on paper", "Elf proudly stands next to its 'art'"] },
  { id: "candy-cane-fishing", title: "Candy cane fishing", needs: ["candy cane", "string", "bowl"], tags: ["baking"], minutes: 10,
    steps: ["Tie string to a candy cane as a fishing rod", "Elf 'fishes' over a bowl of treats"] },
  { id: "sock-sleeping-bag", title: "Sock sleeping bag", needs: ["sock"], tags: ["silly"], minutes: 5,
    steps: ["Tuck the elf into a fuzzy sock up to its chin", "Add a tiny paper 'Do not disturb' sign"] },
  { id: "elf-art-studio", title: "Elf art studio", needs: ["crayon"], tags: ["drawing"], minutes: 10,
    steps: ["Set out paper and crayons", "Elf 'draws' a funny portrait of a family member"] },
  { id: "ornament-juggler", title: "Ornament juggler", needs: ["ornament"], tags: ["silly"], minutes: 5,
    steps: ["Balance a few unbreakable ornaments around the elf's hands", "Pose it mid-juggle on the tree or mantel"] },
  { id: "towel-hammock", title: "Dish towel hammock", needs: ["dish towel", "string"], tags: ["hiding"], minutes: 15,
    steps: ["Tie the towel corners to two chair backs with string", "Elf naps in the hammock"] },
  { id: "superhero-cape", title: "Super-elf to the rescue", needs: ["paper", "tape"], tags: ["superheroes"], minutes: 10,
    steps: ["Cut a small cape from paper and tape it on", "Pose the elf flying off the edge of a shelf"] }
];
