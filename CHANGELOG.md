# Changelog

All notable changes to Orbital. Generated automatically from Conventional Commits — do not edit by hand.

# [1.64.0](https://github.com/jimbuck/orbital/compare/v1.63.1...v1.64.0) (2026-12-18)


### Bug Fixes

* **chat:** let a choose-any question be answered with nothing ticked ([be60682](https://github.com/jimbuck/orbital/commit/be6068287c163dbce3af89d10f42758c24fa8c48))
* **rail:** delete a worktree in the background instead of holding the menu open ([cf7edc1](https://github.com/jimbuck/orbital/commit/cf7edc1f9eb5ab2f2731fd2fca905605c65b300d))


### Features

* **tabs:** name Claude tabs after what they were asked to do ([2251ce4](https://github.com/jimbuck/orbital/commit/2251ce4b102ee4021da75ec0e6740e97d1c9b942))

## [1.63.1](https://github.com/jimbuck/orbital/compare/v1.63.0...v1.63.1) (2026-12-18)


### Bug Fixes

* **updater:** install only from the Update button, never on quit ([ad8d08a](https://github.com/jimbuck/orbital/commit/ad8d08ac0eb63aff6ad86d330b61716fe94a588b))

# [1.63.0](https://github.com/jimbuck/orbital/compare/v1.62.0...v1.63.0) (2026-12-18)


### Features

* **wizard:** a chat and a terminal inside each wizard ([e86f616](https://github.com/jimbuck/orbital/commit/e86f616ffc948b546ca7ac4dcb7c24934fa7e929))

# [1.62.0](https://github.com/jimbuck/orbital/compare/v1.61.0...v1.62.0) (2026-12-17)


### Features

* **chat:** pick the reasoning effort for Claude chats ([d28caa1](https://github.com/jimbuck/orbital/commit/d28caa179d5fc4958cb09b737e0bee876e4b284d))

# [1.61.0](https://github.com/jimbuck/orbital/compare/v1.60.0...v1.61.0) (2026-12-17)


### Features

* **chat:** compact idle Claude chats before the 1-hour prompt cache expires ([0a03e53](https://github.com/jimbuck/orbital/commit/0a03e537d4aef21bb3c5eaa80d430dd9a3cd61dd))
* **chat:** show and stop /loop schedules, mention folders and paths outside the project ([8d5ee83](https://github.com/jimbuck/orbital/commit/8d5ee833666c28a5ec1b09db7a2ecddcf7cc1d73))
* open files anywhere, wizard tabs, and artifacts in full tabs ([64f84e7](https://github.com/jimbuck/orbital/commit/64f84e74852c0c7e4d231524f41a23535e4d39a0))

# [1.60.0](https://github.com/jimbuck/orbital/compare/v1.59.0...v1.60.0) (2026-12-09)


### Features

* **chat:** copy, fork, edit and delete on chat messages ([af13bc6](https://github.com/jimbuck/orbital/commit/af13bc6655dd4bb1b118cc91f5dea8fd28196362))
* **chat:** name resumable sessions with Claude Sonnet ([ca15542](https://github.com/jimbuck/orbital/commit/ca15542a003523f5019409acdc8ce6ec9b6ddecf))

# [1.59.0](https://github.com/jimbuck/orbital/compare/v1.58.0...v1.59.0) (2026-12-08)


### Bug Fixes

* **terminal:** restart an exited shell on Enter, and clear up after a dead console ([93af440](https://github.com/jimbuck/orbital/commit/93af4409b9589352909c38fc16d3ae3250dac55f))


### Features

* **chat:** attach any file to a message, not just images ([b9ae04f](https://github.com/jimbuck/orbital/commit/b9ae04f32877585f6d2b9f307be7b01f1eb89e84))
* **chat:** bring back permission prompts and plan approvals left open ([ede5c38](https://github.com/jimbuck/orbital/commit/ede5c3868ac39fd5c3a670518ae9c49162a9efe7))
* **input:** wrap a selection in brackets or marks, and show chat formatting ([a6916f6](https://github.com/jimbuck/orbital/commit/a6916f6fb9e198e787601dddae92f87b10a0359a))

# [1.58.0](https://github.com/jimbuck/orbital/compare/v1.57.0...v1.58.0) (2026-12-07)


### Bug Fixes

* **agents:** spawn a .cmd shim's target directly, and escape fully for cmd ([c10cd15](https://github.com/jimbuck/orbital/commit/c10cd15b22b720e92a84e612c3ca8eb6d5e0d583))
* **chat:** bring back a question left open when the app or tab closed ([f17ebff](https://github.com/jimbuck/orbital/commit/f17ebffd8ffca71ea0392c36d349cd77c1dcd504))
* **chat:** keep the docked artifact when the chat view remounts ([d77d008](https://github.com/jimbuck/orbital/commit/d77d008012a6381d57e41fda2ca0a52fee95a690))
* **chat:** let the human's queued message beat agent updates at turn end ([af0f4a0](https://github.com/jimbuck/orbital/commit/af0f4a054f717a916cb90428f95c87d7d5f8fe21))
* **chat:** quieter status bar and diff header details ([88a9bc7](https://github.com/jimbuck/orbital/commit/88a9bc7d50e5879704c69f08baa71337b44e85af))
* **chat:** show denied tools as denied in rebuilt history ([062392e](https://github.com/jimbuck/orbital/commit/062392e9d99da50e7473770b7ac8ba6695faac32))
* **cli:** check the caller of worktree remove and split its overrides ([dc431e7](https://github.com/jimbuck/orbital/commit/dc431e72db49d0c9501979964f25e091e4144cdf))
* **cli:** stop an agent wait whose client has gone away ([9bbc133](https://github.com/jimbuck/orbital/commit/9bbc133ccc4c92e08c884dbe21477b8678400e7f))
* **delegation:** auto-report around a mid-level agent's own children ([e9a7203](https://github.com/jimbuck/orbital/commit/e9a72034530d86e6d5adc279e73062800669282b))
* **delegation:** never approve protected paths or reads for a child ([eeef782](https://github.com/jimbuck/orbital/commit/eeef7829db5eeadd61baf94c9db6bfe7b6786ff4))
* **delegation:** only remove worktrees delegation opened ([e536f07](https://github.com/jimbuck/orbital/commit/e536f07efe2c8e538011887a62b0fb31336d7dd6))
* **delegation:** put messages back when the turn they started errors ([94ff8a8](https://github.com/jimbuck/orbital/commit/94ff8a8828f01236b9d76a7bf8ee57226c77df20))
* **delegation:** read an orphan's root from its row when it delegates ([b6e712d](https://github.com/jimbuck/orbital/commit/b6e712d364c0b72446e28681ebd5976739971a56))
* **delegation:** reset wake caps only for a turn the human sent ([0ff1ba6](https://github.com/jimbuck/orbital/commit/0ff1ba6aece7c618c1c80ff44987f132d13f6a92))
* **delegation:** smaller review fixes to delivery, requests and removal ([6839439](https://github.com/jimbuck/orbital/commit/68394398e9df2e676881436568a51ef5f9894ff6))
* **deps:** clear production audit advisories ([18a4634](https://github.com/jimbuck/orbital/commit/18a46348e7369da50eba999c7c6bfef8f7ca61c2))
* **tabs:** confirm live tabs closed alongside an agent with open children ([203c7c1](https://github.com/jimbuck/orbital/commit/203c7c11270789ca309de6c142ac8c365d169913))
* **worktrees:** finish a removal git left half done ([4458690](https://github.com/jimbuck/orbital/commit/44586906082f81737a86c5f8021c4fa0ab09930c))
* **worktrees:** never treat a folder git still works in as leftover ([47e2e22](https://github.com/jimbuck/orbital/commit/47e2e22de3ddec8aebfea5392d8f82855f6a0375))


### Features

* **chat:** click a queued message to edit it ([b503262](https://github.com/jimbuck/orbital/commit/b503262bfe70d1d03a20f5366ed6fac9840537d8))
* **delegation:** say when to delegate and when to use the Agent tool ([9a3fe13](https://github.com/jimbuck/orbital/commit/9a3fe139be59ff376bfd8df1baa582dbc2fe1e51))

# [1.57.0](https://github.com/jimbuck/orbital/compare/v1.56.2...v1.57.0) (2026-12-04)


### Features

* **chat:** reopen closed chats and resume Claude sessions ([0665401](https://github.com/jimbuck/orbital/commit/0665401bd4472411ad8005b9a56dcba1445b2883))

## [1.56.2](https://github.com/jimbuck/orbital/compare/v1.56.1...v1.56.2) (2026-12-04)


### Bug Fixes

* **build:** restore the lock entry npm ci needs ([b18842d](https://github.com/jimbuck/orbital/commit/b18842d8467c4f0ffcac6512ea71ddc30c8f9acb))

## [1.56.1](https://github.com/jimbuck/orbital/compare/v1.56.0...v1.56.1) (2026-12-04)


### Bug Fixes

* **terminal:** right-click no longer pastes ([170254f](https://github.com/jimbuck/orbital/commit/170254f21b0392e6336ac7e9c981b04ee710094a))

# [1.56.0](https://github.com/jimbuck/orbital/compare/v1.55.0...v1.56.0) (2026-12-04)


### Bug Fixes

* **panel:** keep side panel tab labels still when switching tabs ([ab98683](https://github.com/jimbuck/orbital/commit/ab9868341678ad47dcfcb342eeb4b88478056fad))


### Features

* **browser:** a right-click menu, and popups that open as tabs ([e0823c4](https://github.com/jimbuck/orbital/commit/e0823c42d1e8d1956721916cd943687138894f55))
* **chat:** move the session strip under the composer as a status bar ([bf5a3a2](https://github.com/jimbuck/orbital/commit/bf5a3a2cd2df2012b82c4b301ddfa22b332e4048))

# [1.55.0](https://github.com/jimbuck/orbital/compare/v1.54.1...v1.55.0) (2026-12-03)


### Features

* **chat:** hold long pastes as attachments, and preview attachments on hover ([ae7f8d6](https://github.com/jimbuck/orbital/commit/ae7f8d62bccec0767abccac8d7005e2e7e37551b)), closes [#1](https://github.com/jimbuck/orbital/issues/1)
* **files:** edit markdown files in the rich editor ([c05b6a3](https://github.com/jimbuck/orbital/commit/c05b6a321e170ce1449242836d638364e28dbbea))
* **files:** permanently delete from the file tree with Shift ([11f74b7](https://github.com/jimbuck/orbital/commit/11f74b723894f42095c8c93afc650d4405939ca4))
* **tasks:** a redesigned task window with a rich markdown editor ([ff0ac38](https://github.com/jimbuck/orbital/commit/ff0ac38d8fde5ef923b41c9aa750a47f28a3cb89))

## [1.54.1](https://github.com/jimbuck/orbital/compare/v1.54.0...v1.54.1) (2026-12-02)


### Bug Fixes

* **chat:** line the turn timer up with its label ([8f4b48f](https://github.com/jimbuck/orbital/commit/8f4b48f533d727aa24a3d0f0a77e0b63cbef0874))

# [1.54.0](https://github.com/jimbuck/orbital/compare/v1.53.0...v1.54.0) (2026-12-02)


### Features

* **agents:** a default permission level for new chats ([462bb82](https://github.com/jimbuck/orbital/commit/462bb82fee77eddf1a397056cd898a75a29f867c))
* **settings:** a full settings window with pages and search ([f7c3a75](https://github.com/jimbuck/orbital/commit/f7c3a75a07ecb79920bda510974eb0c6e74417ca))

# [1.53.0](https://github.com/jimbuck/orbital/compare/v1.52.0...v1.53.0) (2026-12-02)


### Bug Fixes

* **chat:** keep the empty message box from scrolling ([b9c8cce](https://github.com/jimbuck/orbital/commit/b9c8cce1bd0fea651bdbbe458c341950430a9947))
* **chat:** open file links from the top of the repo, in any checkout ([e60a128](https://github.com/jimbuck/orbital/commit/e60a128c30631c0f4034e9228cc9ca1f7dcf6dab))


### Features

* **chat:** right-click menu, and a copy button that never covers text ([8739132](https://github.com/jimbuck/orbital/commit/8739132aebd25d581dfd3744dae0b8c237fc63e3))

# [1.52.0](https://github.com/jimbuck/orbital/compare/v1.51.0...v1.52.0) (2026-12-02)


### Features

* **chat:** message origins and one send at a time ([2da2722](https://github.com/jimbuck/orbital/commit/2da27226ada3af17cfa15951df434f85682fdc2e))
* **chat:** request hook, open requests and restart detection on sessions ([180db49](https://github.com/jimbuck/orbital/commit/180db49fa40948bdf6f9f6aa1d2e48701ed9fd38))
* **cli:** orbital agent wait ([d4c3b6c](https://github.com/jimbuck/orbital/commit/d4c3b6c8acbf6db2780cf71238c6503c3cb1a2f5))
* **cli:** orbital agents and orbital agent show ([59bf95f](https://github.com/jimbuck/orbital/commit/59bf95faae4c4e6ba497cfd80046f2aec41a5cc9))
* **cli:** orbital worktree remove ([25e5812](https://github.com/jimbuck/orbital/commit/25e58127d3ced4c9068e4de036bcdb2e3a0cd29f))
* **delegation-ui:** agent updates, briefs and steers as transcript items ([3012f2e](https://github.com/jimbuck/orbital/commit/3012f2e730c58548c45ab13e23738479ddd28646))
* **delegation-ui:** count waiting agents on the rail ([6a745fb](https://github.com/jimbuck/orbital/commit/6a745fb80b73d44e4ca9f827ea23339c6b4f84bf))
* **delegation-ui:** delegation state in the store and tree helpers ([a194f0d](https://github.com/jimbuck/orbital/commit/a194f0d46605df49bb6653c7f54219598a1d7385))
* **delegation-ui:** subagents card and started-by line in agent chats ([7826cff](https://github.com/jimbuck/orbital/commit/7826cff9dbf564f897a55b9d2ff1569edd90fceb))
* **delegation-ui:** tab badges and a prompt when closing a parent ([806252f](https://github.com/jimbuck/orbital/commit/806252fb49d4b1b4663c9d696b70e099161b8128))
* **delegation:** delegate, report, and deliver between turns ([6d4e308](https://github.com/jimbuck/orbital/commit/6d4e308fe78e3fd29420ccdbe3a88d303992565d))
* **delegation:** delegation tables, store and limits ([aea7ca1](https://github.com/jimbuck/orbital/commit/aea7ca14d6d86dd648ac5d7587b428c7c1ecec90))
* **delegation:** remove_worktree tool and merged child worktree cleanup ([6caf5db](https://github.com/jimbuck/orbital/commit/6caf5db43410029f324dd904b355dd31e95dcfd5))
* **delegation:** steer, answer, escalate and recover ([ca7f38a](https://github.com/jimbuck/orbital/commit/ca7f38a28d64eb79fa55a23ec5c27b42734b79ac))

# [1.51.0](https://github.com/jimbuck/orbital/compare/v1.50.1...v1.51.0) (2026-12-01)


### Bug Fixes

* **files:** keep unsaved drafts across renames, remounts and closes ([5316334](https://github.com/jimbuck/orbital/commit/531633452c1e85976ff192d38e2ad7e02c760ee5))


### Features

* **files:** files panel opens files as top-level tabs ([cd7e607](https://github.com/jimbuck/orbital/commit/cd7e607954d8dfa8cc4963cd536b22e9c9b1d379))
* **panel:** tabbed right panel with top/bottom snapping ([915feb1](https://github.com/jimbuck/orbital/commit/915feb14482dfde8acc2d6165459fc29f4831d23))
* **tabs:** file tab type with migration from editor tabs ([9c6de05](https://github.com/jimbuck/orbital/commit/9c6de05395089ea0d64c6d71363694ee441e533c))
* **worktrees:** start an agent with a new worktree in one step ([2574c57](https://github.com/jimbuck/orbital/commit/2574c57b28572ca1b8aabb372862b2f7ba5b6ff4))

## [1.50.1](https://github.com/jimbuck/orbital/compare/v1.50.0...v1.50.1) (2026-12-01)


### Bug Fixes

* **build:** sync the lockfile for npm 10 so release builds install ([#23](https://github.com/jimbuck/orbital/issues/23)) ([98dc840](https://github.com/jimbuck/orbital/commit/98dc840342458fd756966987c4d8d6e579136b6b))

# [1.50.0](https://github.com/jimbuck/orbital/compare/v1.49.0...v1.50.0) (2026-12-01)


### Features

* **chat:** chat view for agent tabs ([#22](https://github.com/jimbuck/orbital/issues/22)) ([328816a](https://github.com/jimbuck/orbital/commit/328816a79586ec5dc10bfd2dbacb15e6ffcd8798))

# [1.49.0](https://github.com/jimbuck/orbital/compare/v1.48.0...v1.49.0) (2026-11-24)


### Bug Fixes

* **rail:** let a project's folder drop below the list, and put new folders last ([c10605f](https://github.com/jimbuck/orbital/commit/c10605fd80e289320f17a83a984531badf4c39e7))


### Features

* **rail:** more in a folder's menu: gather rows, move it, open or close it all ([fe77e5b](https://github.com/jimbuck/orbital/commit/fe77e5b613f6ced09b81e2373f10d33bf4768aa1))

# [1.48.0](https://github.com/jimbuck/orbital/compare/v1.47.0...v1.48.0) (2026-11-24)


### Bug Fixes

* **menu:** keep Escape in a context menu from closing the modal under it ([2b1e698](https://github.com/jimbuck/orbital/commit/2b1e6984c7a2b2f3fdba1e4f0d5f208cb8861281))
* **terminal:** restore a terminal's screen on remount instead of replaying a capped log ([44f7658](https://github.com/jimbuck/orbital/commit/44f7658d7fa12ee9ada5117c15e847a03f092eee))


### Features

* **panels:** a grip on the border to collapse and resize the side panels ([1a44120](https://github.com/jimbuck/orbital/commit/1a4412065100f7a8e7da4191c7f283fcb3e71d42))
* **repos:** add repos from a folder's menu, and clone from Azure DevOps ([792772f](https://github.com/jimbuck/orbital/commit/792772faeefb125dfcfca2e01d11e2e200c5af0b))
* **tasks:** a reworked task board with a project picker and menus throughout ([3e64169](https://github.com/jimbuck/orbital/commit/3e64169719374e85e559af0ba07b0f66ce2a5047))
* **worktrees:** a branch prefix setting for new worktrees ([1cc60ae](https://github.com/jimbuck/orbital/commit/1cc60ae3cc213d91969ffa66212b817398021a03))

# [1.47.0](https://github.com/jimbuck/orbital/compare/v1.46.0...v1.47.0) (2026-11-24)


### Features

* **cli:** orbital folder commands for arranging the rail ([e0a57d6](https://github.com/jimbuck/orbital/commit/e0a57d6df283663e0fb48868977fb4ee1d8088e4))
* **rail:** folders inside projects, nested at every level ([629bbc9](https://github.com/jimbuck/orbital/commit/629bbc9c1cdb42047a4a1aedfbfe544acfa23bdc))

# [1.46.0](https://github.com/jimbuck/orbital/compare/v1.45.0...v1.46.0) (2026-11-23)


### Features

* **agents:** brief agents on their project and let them work across its repos ([fa32df0](https://github.com/jimbuck/orbital/commit/fa32df03ca36fa927d237ffa3301a23d3944a6fa))
* group repos into projects ([6f7690e](https://github.com/jimbuck/orbital/commit/6f7690e7ff875e2b8f9f45c7f0e7879afbfbb0c8))
* **projects:** neutral repo-list markers and an opt-in VS Code workspace file ([3e726e4](https://github.com/jimbuck/orbital/commit/3e726e47e8684e544eec00d27086b5aca684ed35))
* **rail:** call the rail's entries repos, not projects ([13a83cc](https://github.com/jimbuck/orbital/commit/13a83cc8eedaf94505977189a9f2c2b7ef48f004))
* **rail:** show projects as groups, with a session in each project ([be82073](https://github.com/jimbuck/orbital/commit/be820734cadc46400fe0faa749a5fc3b21684687))
* **rail:** title the rail Projects and count projects ([c8b7d9f](https://github.com/jimbuck/orbital/commit/c8b7d9f540e07a4db851808d83ad52bf546dc246))
* **tasks:** file tasks under projects, with the repo as an optional tag ([a83540b](https://github.com/jimbuck/orbital/commit/a83540bcce804fc550b29af9c967c9808f446f32))

# [1.45.0](https://github.com/jimbuck/orbital/compare/v1.44.0...v1.45.0) (2026-11-17)


### Bug Fixes

* **editor:** keep a block folded when the line above it gets a new line ([29ef436](https://github.com/jimbuck/orbital/commit/29ef436ebcc16836b301943be8ae385ace9fdb23))
* **editor:** land a search hit on its line when it has to open the editor first ([ac1573b](https://github.com/jimbuck/orbital/commit/ac1573bf2213d69449386a42284747af966bcfa2))
* **tasks:** unlink a task when its worktree is removed ([30d2be7](https://github.com/jimbuck/orbital/commit/30d2be79a7ae6bd5bfd8ebd18bd00b266ed0cc76))


### Features

* **rail:** group projects in folders and order the rail by hand ([c92929e](https://github.com/jimbuck/orbital/commit/c92929e481440f8b6bac90546afeefd625ea86b6))

# [1.44.0](https://github.com/jimbuck/orbital/compare/v1.43.2...v1.44.0) (2026-11-09)


### Features

* **editor:** right-click the file tree's empty space for a root menu ([c75f339](https://github.com/jimbuck/orbital/commit/c75f3394fb701391ce771b5337cab8c52502808e))

## [1.43.2](https://github.com/jimbuck/orbital/compare/v1.43.1...v1.43.2) (2026-11-06)


### Bug Fixes

* **status:** don't flag an unprompted session as needing attention ([6fb2893](https://github.com/jimbuck/orbital/commit/6fb289310cbfd53431c05cfee4bc56d4f847259d))

## [1.43.1](https://github.com/jimbuck/orbital/compare/v1.43.0...v1.43.1) (2026-11-05)


### Bug Fixes

* **editor:** show empty folders in the file tree ([7c25521](https://github.com/jimbuck/orbital/commit/7c25521809a13f72e81fcb7e25f333e100ccbc74))

# [1.43.0](https://github.com/jimbuck/orbital/compare/v1.42.0...v1.43.0) (2026-11-04)


### Features

* **editor:** syntax highlighting for Terraform and other config formats ([feccbfc](https://github.com/jimbuck/orbital/commit/feccbfc4f292a7820213e204111f174163cc5fbd))

# [1.42.0](https://github.com/jimbuck/orbital/compare/v1.41.1...v1.42.0) (2026-10-26)


### Bug Fixes

* **editor:** keep highlighted text aligned at the bottom of a file ([94af876](https://github.com/jimbuck/orbital/commit/94af876695c6ad706a34656d1717fefd71742715))


### Features

* **git:** right-click menu on changed files and folders ([5f3429e](https://github.com/jimbuck/orbital/commit/5f3429e65773c7a2e6ec061ec4b75fc1137b5182))
* **tasks:** one-click archive button on done task cards ([a462ea7](https://github.com/jimbuck/orbital/commit/a462ea7224774f9965934971318adfb0b883fa90))

## [1.41.1](https://github.com/jimbuck/orbital/compare/v1.41.0...v1.41.1) (2026-10-20)


### Bug Fixes

* **git:** list files inside new directories individually ([07c5024](https://github.com/jimbuck/orbital/commit/07c5024c7a6b8b68a2c0016a9cf0ea2fd7e31c8a))

# [1.41.0](https://github.com/jimbuck/orbital/compare/v1.40.0...v1.41.0) (2026-10-08)


### Features

* **platform:** macOS and Linux support ([029856c](https://github.com/jimbuck/orbital/commit/029856c2fdea28d0295b689b641bfcace5e1996b))

# [1.40.0](https://github.com/jimbuck/orbital/compare/v1.39.0...v1.40.0) (2026-10-06)


### Bug Fixes

* **editor:** keep find and selection highlights on their lines ([a3d81cd](https://github.com/jimbuck/orbital/commit/a3d81cdaf3f4ed21d7b74f1d930af7d53866a515))


### Features

* **theme:** accent-tinted text selection ([ddab544](https://github.com/jimbuck/orbital/commit/ddab5441961d76c0b666985be2ceac230749f375))

# [1.39.0](https://github.com/jimbuck/orbital/compare/v1.38.1...v1.39.0) (2026-10-02)


### Features

* **editor:** find/replace widget and selection-occurrence highlights ([79c0695](https://github.com/jimbuck/orbital/commit/79c0695df8f187533745acfb65ef629cda8112fe))

## [1.38.1](https://github.com/jimbuck/orbital/compare/v1.38.0...v1.38.1) (2026-09-30)


### Bug Fixes

* **cli:** validate ORBITAL_WORKTREE_ID / ORBITAL_TERMINAL_ID against this workspace ([3d01b08](https://github.com/jimbuck/orbital/commit/3d01b088d1d4ea794ba3fdc64d01173a6b3f4c3d))
* **editor:** put the fold chip on its header line ([1896c2c](https://github.com/jimbuck/orbital/commit/1896c2c248e67133c54254f91871f06acec0651d))

# [1.38.0](https://github.com/jimbuck/orbital/compare/v1.37.1...v1.38.0) (2026-09-29)


### Bug Fixes

* **tabs:** reorder tabs by drag and drop within a pane strip ([25d9f57](https://github.com/jimbuck/orbital/commit/25d9f576821597c15dda74229d1c6564c1cc2393))
* **worktrees:** stop env sync from overwriting a branch's committed files ([28c9344](https://github.com/jimbuck/orbital/commit/28c9344f431f6339d63ef20990b9234382dc3936))


### Features

* **cli:** cross-project access within a workspace ([891b6fb](https://github.com/jimbuck/orbital/commit/891b6fbb10f786a88de71d7e873eb2b392b3391a))
* **editor:** code folding with gutter markers and Ctrl+Shift+[ / ] ([a743531](https://github.com/jimbuck/orbital/commit/a743531e53cb4d786df1732d4c308ac8ede12b3c))
* **editor:** folder tile view and VS Code-style preview tabs ([977e14e](https://github.com/jimbuck/orbital/commit/977e14e1d3eb5122c9f2f4fcd8064502f17a6b67))
* **editor:** resizable file tree pane ([361c702](https://github.com/jimbuck/orbital/commit/361c702e78b1df631236e45b60ce9779cad1dbeb))
* **git:** show remote branches in the Git panel branch picker ([c8065f8](https://github.com/jimbuck/orbital/commit/c8065f8a54fa29e32356baadebec022c834090ac))
* **tasks:** archive tasks instead of hard-deleting them ([0fd4b56](https://github.com/jimbuck/orbital/commit/0fd4b5601cc8f335317853966d8e4920f765b50c))
* **updater:** replace "Restart to update" with an Update button that closes every window ([925f8a9](https://github.com/jimbuck/orbital/commit/925f8a9e10b3cb5c8a6b7cccee076ac36dfe3fe4))

## [1.37.1](https://github.com/jimbuck/orbital/compare/v1.37.0...v1.37.1) (2026-09-21)


### Bug Fixes

* **panel:** scroll only the lists in the Git and Tasks panels ([982d06f](https://github.com/jimbuck/orbital/commit/982d06faa9e24f1d079cb7ec0119e2c5b8264503))

# [1.37.0](https://github.com/jimbuck/orbital/compare/v1.36.0...v1.37.0) (2026-09-21)


### Features

* **settings:** make every setting per-workspace ([bbda301](https://github.com/jimbuck/orbital/commit/bbda3015ddf55ab68c546d8c8d7e9425e562aa45))

# [1.36.0](https://github.com/jimbuck/orbital/compare/v1.35.0...v1.36.0) (2026-09-21)


### Features

* **settings:** make the code ligatures toggle per-workspace ([9a025ec](https://github.com/jimbuck/orbital/commit/9a025ec89325db0091116f56d9d245708106c8f5))

# [1.35.0](https://github.com/jimbuck/orbital/compare/v1.34.0...v1.35.0) (2026-09-21)


### Features

* **settings:** make the theme per-workspace, like the accent ([aa134bd](https://github.com/jimbuck/orbital/commit/aa134bd8b02db99a22525d5db399ba3beb528f98))

# [1.34.0](https://github.com/jimbuck/orbital/compare/v1.33.0...v1.34.0) (2026-09-18)


### Bug Fixes

* **rail:** stop a project claiming its worktrees' status ([d16425e](https://github.com/jimbuck/orbital/commit/d16425e86adef7e1239c721041d066b5b952b272))


### Features

* **agents:** update an installed skill in place, and tell agents to claim tasks ([c16ef56](https://github.com/jimbuck/orbital/commit/c16ef568cb127d10102d5689a83840a5609db677))
* **editor:** file icons that say what a file is at a glance ([f98e859](https://github.com/jimbuck/orbital/commit/f98e859303ad3ea9f5e5c5511ba8acf5b4214b56))
* **editor:** find in file with Ctrl+F ([503b652](https://github.com/jimbuck/orbital/commit/503b652405b6e23690fdc5dc774d4fc8aef688a0))
* **search:** a command palette, and search across files and contents ([c888ccf](https://github.com/jimbuck/orbital/commit/c888ccf96ae4767dd0f89cb1441e3395992854f0)), closes [#98](https://github.com/jimbuck/orbital/issues/98)
* **settings:** a toggle for the mono font's code ligatures ([5d56707](https://github.com/jimbuck/orbital/commit/5d56707737e44499bc0af88a2a587672123b2292))
* **themes:** let System follow a theme pair, not just the built-ins ([5359c8b](https://github.com/jimbuck/orbital/commit/5359c8b38b91354ea5f9c6762aa0d41befe24600))
* **themes:** twenty light and dark themes, from VS Code to Dracula ([f57e992](https://github.com/jimbuck/orbital/commit/f57e992d4d40c4cbcc1d8e76820775706841b02b))


### Performance Improvements

* **search:** run content search on ripgrep, keeping git grep as the fallback ([7599002](https://github.com/jimbuck/orbital/commit/75990023ef7b2dd270c05b091f0a5c596f83ec95))

# [1.33.0](https://github.com/jimbuck/orbital/compare/v1.32.0...v1.33.0) (2026-09-16)


### Features

* **editor:** mermaid diagrams and syntax-coloured fences in markdown previews ([9bfe463](https://github.com/jimbuck/orbital/commit/9bfe463ead77383c8f17e958d662b15078e99ec0)), closes [#97](https://github.com/jimbuck/orbital/issues/97)
* **tasks:** record who filed a task and surface created / updated times ([a976ce5](https://github.com/jimbuck/orbital/commit/a976ce52e98bf18285451a4dc530c5de198c5ee8)), closes [#89](https://github.com/jimbuck/orbital/issues/89)
* **view:** zoom the UI in and out from the View menu and Ctrl +/-/0 ([96728df](https://github.com/jimbuck/orbital/commit/96728dfa866326e3f54855784412149c777307a3)), closes [#96](https://github.com/jimbuck/orbital/issues/96)

# [1.32.0](https://github.com/jimbuck/orbital/compare/v1.31.0...v1.32.0) (2026-09-11)


### Features

* **editor:** open files as pills, reuse the editor from the git panel ([418595c](https://github.com/jimbuck/orbital/commit/418595c0c17e18bcdfb3b3e0bcfbd371850bd8c2))
* **status:** orbital-themed status dots and a shared comet spinner ([1221bcb](https://github.com/jimbuck/orbital/commit/1221bcbf084032c55c4fd053a5e53f00989db41f))

# [1.31.0](https://github.com/jimbuck/orbital/compare/v1.30.1...v1.31.0) (2026-09-10)


### Features

* **projects:** clone or create a GitHub repository from the Add Project dialog ([4ad3b61](https://github.com/jimbuck/orbital/commit/4ad3b610851c036edab7c61632199e4b9ca0ae42)), closes [#75](https://github.com/jimbuck/orbital/issues/75)
* **projects:** pick which signed-in GitHub account the Add Project dialog acts as ([47b3a47](https://github.com/jimbuck/orbital/commit/47b3a479b5b3418d023ae3c42e52ab24e96388c4))

## [1.30.1](https://github.com/jimbuck/orbital/compare/v1.30.0...v1.30.1) (2026-09-10)


### Bug Fixes

* **cli:** run on the app's own Electron binary; split connect and response timeouts ([0f86f1f](https://github.com/jimbuck/orbital/commit/0f86f1f952f8c16b35cd7ba38621b39080273f3d))
* **db:** transactional multi-statement writes, IMMEDIATE locking, guarded event-path writes ([ab9de05](https://github.com/jimbuck/orbital/commit/ab9de0534a369dd0893653b2cfd5ec75620630a3))
* **editor:** refuse oversize file reads and diffs up front, and say why ([6709fb2](https://github.com/jimbuck/orbital/commit/6709fb2cd499ee9b3f4a1d491d7cc8a6087e5bc9))
* **git:** bound every git spawn with a timeout and refuse terminal prompts ([f74ce6a](https://github.com/jimbuck/orbital/commit/f74ce6af4368f4a99510b97a7148d1516c532536))
* **main:** allow-list openExternal schemes and validate branch names before git sees them ([4f9a07f](https://github.com/jimbuck/orbital/commit/4f9a07fff9a18f07ac52a6396b635e95a23135a8))
* **renderer:** guard git status against stale replies; key browser tabs ([d8d679a](https://github.com/jimbuck/orbital/commit/d8d679aef444242fb0c462c74eae7244a7115579))
* **renderer:** keep a modal open when a control inside it consumed the Escape ([b256e88](https://github.com/jimbuck/orbital/commit/b256e8825b01e2d12c88409ccf3eeec20144dd1f))
* **terminal:** hold a WebGL context only while a terminal is showing; survive context loss ([561c401](https://github.com/jimbuck/orbital/commit/561c401f6341cb3b480b80d8251e3e71937c7a66))


### Performance Improvements

* dedicated git-changed push and structural sharing in applyState ([3668a89](https://github.com/jimbuck/orbital/commit/3668a8985704195dd1f4d6b2e874949184d5c879))
* **editor:** load only the grammars the app maps, on the JavaScript regex engine ([8b00873](https://github.com/jimbuck/orbital/commit/8b0087395b4396f414ba332a6d6c2fc684ffe55b))
* **terminal:** coalesce PTY output, chunked ring buffer, deduped resizes, DOM-driven split drags ([7c69ddc](https://github.com/jimbuck/orbital/commit/7c69ddc96c4da75cda2631c2ef9533a022932556))

# [1.30.0](https://github.com/jimbuck/orbital/compare/v1.29.0...v1.30.0) (2026-09-09)


### Features

* **agent:** resume Codex and Cursor sessions when a tab is respawned ([d86c969](https://github.com/jimbuck/orbital/commit/d86c9698b99369c7b06946d21f6efcb115fc5410)), closes [#68](https://github.com/jimbuck/orbital/issues/68) [#70](https://github.com/jimbuck/orbital/issues/70)

# [1.29.0](https://github.com/jimbuck/orbital/compare/v1.28.0...v1.29.0) (2026-09-09)


### Features

* **agent:** resume Claude sessions when a tab is respawned ([46453e2](https://github.com/jimbuck/orbital/commit/46453e2877acdb11662657e8a1a3f94657d6d6d9)), closes [#68](https://github.com/jimbuck/orbital/issues/68)

# [1.28.0](https://github.com/jimbuck/orbital/compare/v1.27.0...v1.28.0) (2026-09-09)


### Bug Fixes

* **git:** open a change's diff in the pane the user last worked in ([6b97eed](https://github.com/jimbuck/orbital/commit/6b97eedb31110b2ce201d77a3a4c70725847aca0)), closes [#54](https://github.com/jimbuck/orbital/issues/54)
* **titlebar:** keep the logo glow on the live accent colour ([4e1c4a9](https://github.com/jimbuck/orbital/commit/4e1c4a9f6d977484b96a512adcf29d007692aef5))


### Features

* **git:** commit history modal with a lane graph, file list and diffs ([e6df87c](https://github.com/jimbuck/orbital/commit/e6df87c062ac070982edb84397128a4c315ba1e3)), closes [#28](https://github.com/jimbuck/orbital/issues/28)
* **titlebar:** draw the real Orbital mark instead of the CSS orb ([ab2d3d1](https://github.com/jimbuck/orbital/commit/ab2d3d1944c46bd8c6a61c7e503f6cd5a250aca9)), closes [#69](https://github.com/jimbuck/orbital/issues/69)


### Performance Improvements

* **git:** read a commit's message and file lists concurrently ([2131d34](https://github.com/jimbuck/orbital/commit/2131d34d25bef6a217ebbb91e484340ec628a4c0))

# [1.27.0](https://github.com/jimbuck/orbital/compare/v1.26.0...v1.27.0) (2026-09-09)


### Features

* **worktree:** copy env files at creation and on request, never live ([3747580](https://github.com/jimbuck/orbital/commit/3747580e7df8ac2c41afcd37e65e22e03bfc3580))

# [1.26.0](https://github.com/jimbuck/orbital/compare/v1.25.1...v1.26.0) (2026-09-04)


### Features

* **settings:** per-workspace accent colour ([07b08f6](https://github.com/jimbuck/orbital/commit/07b08f6dc4c787c2fdb7514ac8aac1ea94768e96))

## [1.25.1](https://github.com/jimbuck/orbital/compare/v1.25.0...v1.25.1) (2026-09-04)


### Bug Fixes

* **editor:** keep renamed folders open, warn before binning unsaved edits, tidy errno messages ([e04a250](https://github.com/jimbuck/orbital/commit/e04a2500f317d84332e15ebafb16e3743f871ec3)), closes [#17](https://github.com/jimbuck/orbital/issues/17)
* **editor:** spare the current render's images when the preview cache evicts ([1286e1a](https://github.com/jimbuck/orbital/commit/1286e1a3c4b07094044074e8695b246de33d9235))
* **git:** contain gitDiff paths before the --no-index fallback ([ace58dc](https://github.com/jimbuck/orbital/commit/ace58dc749919a5cf40d808822b9873f4f961947))
* **main:** name-check new files on save, expand linked dirs, and catch rail hand-offs ([dd1b049](https://github.com/jimbuck/orbital/commit/dd1b0494a0f87fcedeb60ae3ee1e298984ef82fc)), closes [#18](https://github.com/jimbuck/orbital/issues/18)
* **main:** refuse to move a tab into a pane of another worktree ([c17cb01](https://github.com/jimbuck/orbital/commit/c17cb01cdb2f1f0cc5500303fafd2ce93852b24f))
* **worktree:** make the node_modules copy report, resume, and run one at a time ([45c5baf](https://github.com/jimbuck/orbital/commit/45c5baf59ad82a8023432a9e1bbb38b76765c23a))


### Performance Improvements

* **editor:** re-render the markdown preview once typing pauses ([6380a0a](https://github.com/jimbuck/orbital/commit/6380a0acee2e6656bcec34d2ee5c534511a73015))

# [1.25.0](https://github.com/jimbuck/orbital/compare/v1.24.2...v1.25.0) (2026-09-04)


### Features

* **editor:** line-number gutter and right-click editing menu ([9288b74](https://github.com/jimbuck/orbital/commit/9288b74a72ef7bf1e7fd433e6e8c959587437fae))

## [1.24.2](https://github.com/jimbuck/orbital/compare/v1.24.1...v1.24.2) (2026-08-19)


### Bug Fixes

* contain renderer-supplied paths in main-process file operations ([#18](https://github.com/jimbuck/orbital/issues/18)) ([334938e](https://github.com/jimbuck/orbital/commit/334938eef554631ede80fa76ca09a223e5829319)), closes [#34](https://github.com/jimbuck/orbital/issues/34) [#41](https://github.com/jimbuck/orbital/issues/41)

## [1.24.1](https://github.com/jimbuck/orbital/compare/v1.24.0...v1.24.1) (2026-08-19)


### Bug Fixes

* bind editor tabs to their own worktree and budget the preview cache by size ([#21](https://github.com/jimbuck/orbital/issues/21)) ([c9e50ef](https://github.com/jimbuck/orbital/commit/c9e50efb04d4045083c385f9551cf18376c5e8b2))
* write only changed settings keys so concurrent windows stop clobbering each other ([#20](https://github.com/jimbuck/orbital/issues/20)) ([1f18650](https://github.com/jimbuck/orbital/commit/1f1865066a093fc2bd4c9c9aee61a933b5af5c53)), closes [#40](https://github.com/jimbuck/orbital/issues/40) [#39](https://github.com/jimbuck/orbital/issues/39)

# [1.24.0](https://github.com/jimbuck/orbital/compare/v1.23.0...v1.24.0) (2026-08-19)


### Features

* right-click file operations in the editor tree ([#17](https://github.com/jimbuck/orbital/issues/17)) ([5e17ea4](https://github.com/jimbuck/orbital/commit/5e17ea45b22a8787d5b7adb26dfbcd22d117198a))

# [1.23.0](https://github.com/jimbuck/orbital/compare/v1.22.1...v1.23.0) (2026-08-19)


### Features

* theme switching from the view menu ([#16](https://github.com/jimbuck/orbital/issues/16)) ([782cf90](https://github.com/jimbuck/orbital/commit/782cf90d3090f28e7f56076d90edfdb29f120435))

## [1.22.1](https://github.com/jimbuck/orbital/compare/v1.22.0...v1.22.1) (2026-08-19)


### Bug Fixes

* ctrl+c copies the terminal selection to the clipboard ([#14](https://github.com/jimbuck/orbital/issues/14)) ([9a125b3](https://github.com/jimbuck/orbital/commit/9a125b3bb3debe7e9252d1bfe9ec751c3005b329))
* render local images in markdown previews ([#15](https://github.com/jimbuck/orbital/issues/15)) ([676a59c](https://github.com/jimbuck/orbital/commit/676a59cb5ba58729d8d0ec188f8627ae52c74a6d))

# [1.22.0](https://github.com/jimbuck/orbital/compare/v1.21.0...v1.22.0) (2026-08-13)


### Features

* named agent profiles, each owning its own hook installs ([#13](https://github.com/jimbuck/orbital/issues/13)) ([052730c](https://github.com/jimbuck/orbital/commit/052730c7823d05300d66a8a111b92cacd1584e90))

# [1.21.0](https://github.com/jimbuck/orbital/compare/v1.20.1...v1.21.0) (2026-08-11)


### Features

* teach agents the orbital CLI, and fill the CLI's gaps ([#12](https://github.com/jimbuck/orbital/issues/12)) ([3561e5b](https://github.com/jimbuck/orbital/commit/3561e5b7a84aafd18a51872fafeca46f20347967))

## [1.20.1](https://github.com/jimbuck/orbital/compare/v1.20.0...v1.20.1) (2026-08-11)


### Bug Fixes

* show progress while a worktree is being removed ([feb8b42](https://github.com/jimbuck/orbital/commit/feb8b42f44406aa7ee7b4ba27987a060aab5c760))

# [1.20.0](https://github.com/jimbuck/orbital/compare/v1.19.0...v1.20.0) (2026-08-11)


### Features

* configurable agents with per-workspace profile directories ([#11](https://github.com/jimbuck/orbital/issues/11)) ([79bb3f1](https://github.com/jimbuck/orbital/commit/79bb3f1d9a4da476e5bf3cb01baff65b1e46a86e))

# [1.19.0](https://github.com/jimbuck/orbital/compare/v1.18.0...v1.19.0) (2026-08-11)


### Features

* auto-focus a terminal tab when it opens or is selected ([1c9d4d7](https://github.com/jimbuck/orbital/commit/1c9d4d70433278ee6002ff5353b2caccbcdc7923))

# [1.18.0](https://github.com/jimbuck/orbital/compare/v1.17.0...v1.18.0) (2026-07-24)


### Bug Fixes

* point Claude hooks at the installed app, not a dev checkout ([0fb8c54](https://github.com/jimbuck/orbital/commit/0fb8c547cf32acb6a789fa35ac127f0167c8a068)), closes [#10](https://github.com/jimbuck/orbital/issues/10)


### Features

* confirm before closing a terminal with a running process ([604c11f](https://github.com/jimbuck/orbital/commit/604c11f20fb34c3acfeeb952633696c2abca4b42)), closes [#9](https://github.com/jimbuck/orbital/issues/9)

# [1.17.0](https://github.com/jimbuck/orbital/compare/v1.16.0...v1.17.0) (2026-07-24)


### Bug Fixes

* typing clears needs-attention on terminal tabs, not just agent tabs ([0854811](https://github.com/jimbuck/orbital/commit/0854811885b9c3266dfb3830c2f8b75618c6f21e))


### Features

* flash the taskbar button when an agent flips to needs-attention ([2f5d6e6](https://github.com/jimbuck/orbital/commit/2f5d6e6649e5db636469e1ae5637ce38aaa3aaa0))
* gitignored files in the editor tree + always-editable files ([7715700](https://github.com/jimbuck/orbital/commit/7715700ae1c4b7aafb2af093cbe7d7b7b63dae73)), closes [#11](https://github.com/jimbuck/orbital/issues/11)

# [1.16.0](https://github.com/jimbuck/orbital/compare/v1.15.0...v1.16.0) (2026-07-22)


### Features

* globally unique task numbers ([adbfefc](https://github.com/jimbuck/orbital/commit/adbfefc2c43f146c45e2ef6f0b1ea2e042b627c5)), closes [12/#12](https://github.com/jimbuck/orbital/issues/12)

# [1.15.0](https://github.com/jimbuck/orbital/compare/v1.14.2...v1.15.0) (2026-07-21)


### Bug Fixes

* single-fire terminal paste and right-click copy/paste rules ([bb25793](https://github.com/jimbuck/orbital/commit/bb25793ab7475b1bf3044c8339f1d72a2b96765d))


### Features

* folder-level stage/unstage/revert buttons in git panel ([32fee59](https://github.com/jimbuck/orbital/commit/32fee590268c958c9acff7d22fe784ece3c73370))
* make left/right panes collapsible ([325752c](https://github.com/jimbuck/orbital/commit/325752c461288f60af8c8dba64b2a7ce5f7c5185))
* open an existing branch in a new worktree ([8196fa4](https://github.com/jimbuck/orbital/commit/8196fa4c2377623d53582ef0c1535e4ab0746fc6))
* recent workspaces jump list on the Windows taskbar ([58c31fa](https://github.com/jimbuck/orbital/commit/58c31fa1d55e99de36efff8e423f4d883e3ef54c))

## [1.14.2](https://github.com/jimbuck/orbital/compare/v1.14.1...v1.14.2) (2026-07-20)


### Bug Fixes

* persist file editor state across tab switches ([#9](https://github.com/jimbuck/orbital/issues/9)) ([4ce6b50](https://github.com/jimbuck/orbital/commit/4ce6b5050b3e6094e38e82ca6b8308404bf30484))

## [1.14.1](https://github.com/jimbuck/orbital/compare/v1.14.0...v1.14.1) (2026-07-20)


### Bug Fixes

* use regular dash instead of emdash in window title ([10273a5](https://github.com/jimbuck/orbital/commit/10273a52d34d4fc82175ef07da0a69d6001f1f53))

# [1.14.0](https://github.com/jimbuck/orbital/compare/v1.13.3...v1.14.0) (2026-07-20)


### Features

* edit workspace name in Settings ([#7](https://github.com/jimbuck/orbital/issues/7)) ([bb64e2a](https://github.com/jimbuck/orbital/commit/bb64e2a88bdf3847b5d71edc564b7df9c834b055))
* include workspace name in the OS window title ([#8](https://github.com/jimbuck/orbital/issues/8)) ([ded7a91](https://github.com/jimbuck/orbital/commit/ded7a9142efadb6cd828693fdfdba2755670573c))

## [1.13.3](https://github.com/jimbuck/orbital/compare/v1.13.2...v1.13.3) (2026-07-20)


### Bug Fixes

* modals no longer close on outside click or drag-release ([#6](https://github.com/jimbuck/orbital/issues/6)) ([1db6503](https://github.com/jimbuck/orbital/commit/1db650338ff0e75d601355e14e692ae4b2a9dfcc))

## [1.13.2](https://github.com/jimbuck/orbital/compare/v1.13.1...v1.13.2) (2026-07-17)


### Bug Fixes

* background worktree node_modules copy and show a setting-up indicator ([bda2e18](https://github.com/jimbuck/orbital/commit/bda2e18021f89297b7b719e14d4bd7e2ea4f64f8))

## [1.13.1](https://github.com/jimbuck/orbital/compare/v1.13.0...v1.13.1) (2026-07-10)


### Bug Fixes

* show filename not full path in git changed-files tree ([4e1e5a6](https://github.com/jimbuck/orbital/commit/4e1e5a615436e30a69fa1fd27e0f33daa112b3af))

# [1.13.0](https://github.com/jimbuck/orbital/compare/v1.12.1...v1.13.0) (2026-07-10)


### Features

* mouse copy/paste and a focus-aware Edit menu for terminals ([0aa91ef](https://github.com/jimbuck/orbital/commit/0aa91ef5fb250f65447ef44c07b9fef93540e9fd))

## [1.12.1](https://github.com/jimbuck/orbital/compare/v1.12.0...v1.12.1) (2026-07-09)


### Bug Fixes

* report Orbital as the Windows exe FileDescription ([0382d83](https://github.com/jimbuck/orbital/commit/0382d8358df88698936cf9689cad41189ef7ab90))

# [1.12.0](https://github.com/jimbuck/orbital/compare/v1.11.0...v1.12.0) (2026-07-09)


### Bug Fixes

* make worktree-backed flight deletion reliable on Windows ([977f9e1](https://github.com/jimbuck/orbital/commit/977f9e1d854b3daa700837d5999e26c17689ede3))


### Features

* add Cursor CLI agent + per-agent visibility toggles ([47d2eef](https://github.com/jimbuck/orbital/commit/47d2eeff4f11ab5f79203eb9a455dc8072f34958))
* clean up the kanban board ([8418259](https://github.com/jimbuck/orbital/commit/84182596f8fc6dd61d6fda6fd83cbe38b73c932d))
* internal/external link handling for terminal, editor, and browser ([b7682a4](https://github.com/jimbuck/orbital/commit/b7682a4fa0c9e86324cddc3a56c044e055de2f6f))
* light/dark/system theme toggle ([5cd516f](https://github.com/jimbuck/orbital/commit/5cd516f4e674217fecb219aa3fc0cb6c3198bc62))
* markdown editor with write/preview toggle for task descriptions ([09e6e2c](https://github.com/jimbuck/orbital/commit/09e6e2c2963c8a1f03d362c5ee4d60e8241fff6f))
* opt-in rotating debug logging ([1edecdc](https://github.com/jimbuck/orbital/commit/1edecdc47f72fa23f8b1e54a02eb9e19e881faf1))
* periodic background git fetch (toggleable, on by default) ([e9271b4](https://github.com/jimbuck/orbital/commit/e9271b47d97dca94d19d1a326c1282d69ffda295))
* render git changes as a collapsible tree ([b723adf](https://github.com/jimbuck/orbital/commit/b723adf23dce73e8c93dc1bb8dff9945b2465239))
* suggest recently-used tags when editing task tags ([32bf669](https://github.com/jimbuck/orbital/commit/32bf6698b6536fed911e5d6805bf91ddbf054fdf))

# [1.11.0](https://github.com/jimbuck/orbital/compare/v1.10.0...v1.11.0) (2026-07-08)


### Features

* add Draft task status ([6109788](https://github.com/jimbuck/orbital/commit/6109788f1109bd492ab2956998a39629c3bf9889))

# [1.10.0](https://github.com/jimbuck/orbital/compare/v1.9.1...v1.10.0) (2026-07-08)


### Features

* use official Claude and OpenAI brand marks for agent icons ([8951a29](https://github.com/jimbuck/orbital/commit/8951a29b6a02ec5da00c265f9aa81908c8d9f7d3))

## [1.9.1](https://github.com/jimbuck/orbital/compare/v1.9.0...v1.9.1) (2026-07-08)


### Bug Fixes

* spawn terminal PTY at the renderer-reported size to avoid jumbled agent startup ([caee2d5](https://github.com/jimbuck/orbital/commit/caee2d53e4161c887e5dde7b08dc20b565bdc9d7))

# [1.9.0](https://github.com/jimbuck/orbital/compare/v1.8.2...v1.9.0) (2026-07-08)


### Features

* task card right-click menu; enlarge the Edit Task modal ([74cecca](https://github.com/jimbuck/orbital/commit/74ceccacb09ca18da70f4337992a37173ccce400))

## [1.8.2](https://github.com/jimbuck/orbital/compare/v1.8.1...v1.8.2) (2026-07-08)


### Bug Fixes

* restore Open in Explorer/Terminal actions on the workspace row menu ([482c701](https://github.com/jimbuck/orbital/commit/482c7014c04afce7eae923202c590d99cb39a83c))

## [1.8.1](https://github.com/jimbuck/orbital/compare/v1.8.0...v1.8.1) (2026-07-08)


### Bug Fixes

* replace per-directory chokidar watchers with native recursive fs.watch ([3456a3e](https://github.com/jimbuck/orbital/commit/3456a3e3b29674b98ccfb60a8ca29edff46e5c6d))

# [1.8.0](https://github.com/jimbuck/orbital/compare/v1.7.0...v1.8.0) (2026-07-08)


### Features

* codex provider, FIFO tasks, flight menu actions, live file tree, recursive env sync ([3f81997](https://github.com/jimbuck/orbital/commit/3f8199735d6d167b5a09b568c3b80b944284b64e))

# [1.7.0](https://github.com/jimbuck/orbital/compare/v1.6.0...v1.7.0) (2026-07-08)


### Bug Fixes

* typing at an idle prompt resets needs-attention to idle, not working ([7337483](https://github.com/jimbuck/orbital/commit/733748325888209f0b62dc785eb4c6321c60e78c))


### Features

* paste clipboard images into terminals as scratch-file paths ([139a180](https://github.com/jimbuck/orbital/commit/139a180f612cabda60e0658609e27c83490b2ea0))
* workspace header row is the root Flight; chevron only with worktrees ([b103b39](https://github.com/jimbuck/orbital/commit/b103b39dd4e495fdf866c6f937c2a7c04b2727dc))

# [1.6.0](https://github.com/jimbuck/orbital/compare/v1.5.0...v1.6.0) (2026-07-07)


### Bug Fixes

* drop stale hook status events so an idle flight can't spin forever ([f871bde](https://github.com/jimbuck/orbital/commit/f871bdeb195963e2a2d662ea11ce97d9bfb375a7))
* key editor tabs by id so a new diff tab shows the clicked file ([80d3e77](https://github.com/jimbuck/orbital/commit/80d3e7761d66e24ba1be74f2491e31826d61075c))
* release worktree locks before deleting a Flight ([ef1bc54](https://github.com/jimbuck/orbital/commit/ef1bc547cbd18e076b4688486dd493d9ec7e4465))


### Features

* 'Clear Status' flight menu item force-resets a stuck status ([1f67a8e](https://github.com/jimbuck/orbital/commit/1f67a8e50e81f91a173246771af1c21434f69415))
* edit tasks in a modal, cards become display-only ([90f3c06](https://github.com/jimbuck/orbital/commit/90f3c06d9081eba70ae8d0d9535c8c5061278e94))
* new Flights start with an empty pane instead of an auto-opened terminal ([7725f29](https://github.com/jimbuck/orbital/commit/7725f29cd56951b1df1539e96c9a86065c991ee6))
* switch or create branches from the git panel (root flight only) ([465ed04](https://github.com/jimbuck/orbital/commit/465ed04ca777a8ad25557dae2058b46aee2f164f))
* task panel is always a list; expand opens the kanban ([50a99db](https://github.com/jimbuck/orbital/commit/50a99dbca0cd88fdf6316bf9b076f496b89556d2))

# [1.5.0](https://github.com/jimbuck/orbital/compare/v1.4.0...v1.5.0) (2026-07-07)


### Bug Fixes

* give all enabled buttons a pointer cursor ([483e9b4](https://github.com/jimbuck/orbital/commit/483e9b46e6e636a681f0bb7baa41fdc2c286c05a))
* give the right-panel task list its own scroll region ([665feac](https://github.com/jimbuck/orbital/commit/665feac9ac4a76cc8d65109dd0f40666078954ea))
* keep the titlebar bottom border continuous under menus and window controls ([4d6adf1](https://github.com/jimbuck/orbital/commit/4d6adf180545f57dd1b3de831f2451857e36a42d))


### Features

* allow workspaces to be renamed from the rail context menu ([1c388e4](https://github.com/jimbuck/orbital/commit/1c388e4a1afa61321482d662f0f098ed7d63c675))
* **cli:** add task show and task delete, list tags in task list ([5fb25c0](https://github.com/jimbuck/orbital/commit/5fb25c072324a3424498ed35c4c463d7d1c76469))
* default env sync covers agent config dirs and node_modules ([04b3048](https://github.com/jimbuck/orbital/commit/04b3048be92432ca3081472bf334e820b285e700))
* expand tasks with tags plus editable descriptions in the panel ([f0b9475](https://github.com/jimbuck/orbital/commit/f0b9475ed4e76aaaa0d5028d12c81cb9568f3a5d))
* hover-revealed Add Task placeholder in board columns ([03e9544](https://github.com/jimbuck/orbital/commit/03e95440d9ba60756fa020df912ed83095d1c36c))
* right-click context menu on tabs (rename, split, close, close others) ([8cc5d6d](https://github.com/jimbuck/orbital/commit/8cc5d6dc85b24b7cc5fdeb258ac5243af2f4635b))
* syntax highlighting while editing in the editor tab ([7fb960b](https://github.com/jimbuck/orbital/commit/7fb960b2ab0c9fa821ed2c7d6c00da6d00f554ba))

# [1.4.0](https://github.com/jimbuck/orbital/compare/v1.3.1...v1.4.0) (2026-07-07)


### Bug Fixes

* resync flight branch names after external checkouts ([fd3e3f7](https://github.com/jimbuck/orbital/commit/fd3e3f74f4920aefa5c9d0ef34f3acf380616833))


### Features

* draggable resize for the workspace rail and right panel ([13a2d6f](https://github.com/jimbuck/orbital/commit/13a2d6fb43779cbdf96d0eafe59dd6a65e644d73))

## [1.3.1](https://github.com/jimbuck/orbital/compare/v1.3.0...v1.3.1) (2026-07-07)


### Bug Fixes

* allow WebAssembly in renderer CSP so shiki syntax highlighting works ([0c13075](https://github.com/jimbuck/orbital/commit/0c1307556fd7a6a4925f64eae684351686bb7f81))

# [1.3.0](https://github.com/jimbuck/orbital/compare/v1.2.2...v1.3.0) (2026-07-07)


### Features

* satellite in the app icon is now the taskbar alert badge ([#4](https://github.com/jimbuck/orbital/issues/4)) ([c078411](https://github.com/jimbuck/orbital/commit/c0784118b310658cb97fd888462302ca583d52d9))

## [1.2.2](https://github.com/jimbuck/orbital/compare/v1.2.1...v1.2.2) (2026-07-06)


### Bug Fixes

* stop rebuilding node-pty at package time (hangs CI) ([7098b5b](https://github.com/jimbuck/orbital/commit/7098b5b9d8a67b349107f3f6136b8535e079bcba))

## [1.2.1](https://github.com/jimbuck/orbital/compare/v1.2.0...v1.2.1) (2026-07-06)


### Bug Fixes

* override node-gyp to v11 so CI can rebuild node-pty ([941b72c](https://github.com/jimbuck/orbital/commit/941b72c6a967be0f61df1755e07b09de0b7a3ae6))

## [1.2.0](https://github.com/jimbuck/orbital/compare/v1.1.0...v1.2.0) (2026-07-06)


### Features

* agent task workflow and live dev-server registry ([08899ed](https://github.com/jimbuck/orbital/commit/08899ed182f4a25d14af97e9f06687a1e9f8495a))
* background auto-update, release tooling, and performance overhaul ([68e407c](https://github.com/jimbuck/orbital/commit/68e407c8ec363bea80f37a7e1716ad958e48ba93))
* editor image rendering and syntax-highlighted diffs ([8adc7f3](https://github.com/jimbuck/orbital/commit/8adc7f36fc2cd53d02d46c5ffa7b12d3835d2179))
* remove-workspace and delete-task affordances, README overhaul ([2e2c4aa](https://github.com/jimbuck/orbital/commit/2e2c4aaa4ca0a0c3ebdf1e26391628cbf68010a9))


### Bug Fixes

* use dedicated token for release-please PRs ([2bcc6d7](https://github.com/jimbuck/orbital/commit/2bcc6d7b43fcf34cf303095d9d8aa226af5285fd))
