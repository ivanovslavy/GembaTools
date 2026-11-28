// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title GembaERC20Advanced
 * @author Gemba EOOD (https://gembatools.io)
 * @notice Advanced ERC20 token with configurable tax, built-in presale, and a launch anti-bot guard.
 *
 * v2 (28.11.2026, audit of 26.11.2026 H1/H2):
 *  - NO ban list. An owner-controlled blacklist could ban the DEX pair and stop every sale (a honeypot),
 *    and after renounceOwnership the ban was permanent.
 *  - The anti-bot is no longer started by the owner at any time for any length. Its three settings are
 *    fixed at creation and capped here: duration <= 15 minutes, max wallet on BUY <= 3 % of the supply
 *    (0 = no limit), BURNED sell tax <= 50 % (0 = none). It starts by itself, once, when the owner first
 *    adds liquidity, and after it ends there is no limit and no anti-bot tax, forever.
 *  - The token creates its own Uniswap-V2 pool (token / wrapped native) at deploy and registers it, so the
 *    guard knows the pool from the first block. Until the owner's first liquidity nobody else can trade
 *    with that pool (no one can seed it at a wrong price or start the clock), and ownership cannot be
 *    renounced before trading has opened (the pool would stay closed forever).
 *  - Plain wallet-to-wallet transfers and presale purchases are never limited by the guard.
 *
 * Created via GembaTools — https://gembatools.io
 */

interface IGembaV2Factory {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
    function createPair(address tokenA, address tokenB) external returns (address pair);
}

struct AdvancedTokenParams {
    string name;
    string symbol;
    uint8 tokenDecimals;
    uint256 totalSupply;
    uint256 presaleAmount;
    address owner;
    address taxReceiver;
    uint16 buyTax;
    uint16 sellTax;
    uint16 transferTax;
    bool taxOnBuy;
    bool taxOnSell;
    bool taxOnTransfer;
    // v2: the launch guard (fixed at creation) and the pool venue
    uint32 antiBotDuration;      // seconds, 0 = no guard, <= MAX_ANTIBOT_DURATION
    uint16 antiBotMaxWalletBps;  // max balance after a BUY, in bps of the initial supply; 0 = no limit, <= 300
    uint16 antiBotSellBurnBps;   // share of a SELL that is burned; 0 = none, <= 5000
    address v2Factory;           // Uniswap-V2 style factory of this network
    address weth;                // wrapped native of this network
}

contract GembaERC20Advanced is ERC20, Ownable, ReentrancyGuard {

    // ======================== TAX ========================

    uint16 public buyTax;
    uint16 public sellTax;
    uint16 public transferTax;
    uint16 public constant MAX_TAX = 500;

    address public taxReceiver;

    bool public taxOnBuy;
    bool public taxOnSell;
    bool public taxOnTransfer;

    bool public presaleBuyersExcluded;
    uint16 public presaleBuyersReducedTax;

    mapping(address => bool) public isExcludedFromTax;
    mapping(address => bool) public isDexPair;

    // ======================== PRESALE ========================

    bool public presaleActive;
    bool public presaleFinalized;
    uint256 public presaleRate;
    uint256 public presaleMaxPerWallet;
    uint256 public presaleTokensLeft;
    uint256 public presaleEthCollected;

    mapping(address => uint256) public presalePurchased;
    mapping(address => bool) public isPresaleBuyer;

    // ======================== LAUNCH GUARD ========================

    string public constant VERSION = "2.0.0";

    uint256 public constant MAX_ANTIBOT_DURATION = 15 minutes;
    uint16 public constant MAX_ANTIBOT_MAX_WALLET_BPS = 300;   // 3 %
    uint16 public constant MAX_ANTIBOT_SELL_BURN_BPS = 5_000;  // 50 %
    uint256 private constant BPS = 10_000;

    /// @notice The Uniswap-V2 pool (token / wrapped native) this token created at deploy. The guard watches it.
    address public immutable mainPair;
    /// @notice Supply at creation; the max-wallet limit is a share of THIS number (burns do not shrink it).
    uint256 public immutable INITIAL_SUPPLY;

    uint256 public immutable antiBotDuration;
    uint16 public immutable antiBotMaxWalletBps;
    uint16 public immutable antiBotSellBurnBps;

    /// @notice When the owner first added liquidity (0 = trading not open yet). Set once, never again.
    uint256 public tradingOpenedAt;
    /// @notice Tokens burned by the guard's sell tax.
    uint256 public totalAntiBotBurned;

    error TradingNotOpen();
    error AntiBotMaxWalletExceeded(uint256 balanceAfter, uint256 limit);
    error RenounceBeforeTradingOpen();

    // ======================== EVENTS ========================

    event TaxUpdated(uint16 buyTax, uint16 sellTax, uint16 transferTax);
    event TaxReceiverUpdated(address indexed oldReceiver, address indexed newReceiver);
    event TaxConfigUpdated(bool onBuy, bool onSell, bool onTransfer);
    event AddressExcluded(address indexed account, bool excluded);
    event DexPairUpdated(address indexed pair, bool isPair);

    event PresaleOpened(uint256 rate, uint256 tokensAvailable, uint256 maxPerWallet);
    event PresaleClosed();
    event PresaleFinalized(uint256 ethCollected, uint256 unsoldTokens);
    event TokensPurchased(address indexed buyer, uint256 ethAmount, uint256 tokenAmount);
    event PresaleBuyerTaxConfig(bool excluded, uint16 reducedRate);

    event TradingOpened(uint256 openedAt, uint256 antiBotEndsAt);
    event AntiBotBurned(address indexed seller, uint256 amount);

    event CreatedViaGembaTools(address indexed token, string name, string symbol);

    // ======================== CONSTRUCTOR ========================

    uint8 private immutable _decimals;

    constructor(AdvancedTokenParams memory p) ERC20(p.name, p.symbol) Ownable(p.owner) {
        require(p.owner != address(0), "GembaERC20Advanced: zero owner");
        require(p.buyTax <= MAX_TAX, "GembaERC20Advanced: buy tax exceeds 5%");
        require(p.sellTax <= MAX_TAX, "GembaERC20Advanced: sell tax exceeds 5%");
        require(p.transferTax <= MAX_TAX, "GembaERC20Advanced: transfer tax exceeds 5%");
        require(p.antiBotDuration <= MAX_ANTIBOT_DURATION, "GembaERC20Advanced: anti-bot longer than 15 minutes");
        require(p.antiBotMaxWalletBps <= MAX_ANTIBOT_MAX_WALLET_BPS, "GembaERC20Advanced: anti-bot max wallet above 3%");
        require(p.antiBotSellBurnBps <= MAX_ANTIBOT_SELL_BURN_BPS, "GembaERC20Advanced: anti-bot sell burn above 50%");
        require(p.v2Factory != address(0) && p.weth != address(0), "GembaERC20Advanced: zero venue");

        antiBotDuration = p.antiBotDuration;
        antiBotMaxWalletBps = p.antiBotMaxWalletBps;
        antiBotSellBurnBps = p.antiBotSellBurnBps;

        // The pool exists from the first block. If someone created it already (the address of a new token is
        // predictable), it is reused instead of letting that pre-creation block the deploy.
        address pair = IGembaV2Factory(p.v2Factory).getPair(address(this), p.weth);
        if (pair == address(0)) pair = IGembaV2Factory(p.v2Factory).createPair(address(this), p.weth);
        mainPair = pair;
        isDexPair[pair] = true;
        emit DexPairUpdated(pair, true);

        _decimals = p.tokenDecimals;
        taxReceiver = p.taxReceiver == address(0) ? p.owner : p.taxReceiver;
        buyTax = p.buyTax;
        sellTax = p.sellTax;
        transferTax = p.transferTax;
        taxOnBuy = p.taxOnBuy;
        taxOnSell = p.taxOnSell;
        taxOnTransfer = p.taxOnTransfer;

        isExcludedFromTax[p.owner] = true;

        uint256 totalTokens = p.totalSupply * 10 ** p.tokenDecimals;
        uint256 presaleTokens = p.presaleAmount * 10 ** p.tokenDecimals;
        require(presaleTokens <= totalTokens, "GembaERC20Advanced: presale exceeds supply");

        if (presaleTokens > 0) {
            _mint(address(this), presaleTokens);
        }
        _mint(p.owner, totalTokens - presaleTokens);
        INITIAL_SUPPLY = totalTokens;

        emit CreatedViaGembaTools(address(this), p.name, p.symbol);
    }

    // ======================== DECIMALS ========================

    function decimals() public view virtual override returns (uint8) {
        return _decimals;
    }

    // ======================== TRANSFER LOGIC ========================

    function _update(address from, address to, uint256 amount) internal virtual override {
        if (from != address(0) && to != address(0)) {
            address pair = mainPair;
            bool fromPair = from == pair;
            bool toPair = to == pair;
            if (fromPair || toPair) {
                address own = owner();
                bool ownerSide = from == own || to == own;
                if (tradingOpenedAt == 0) {
                    // Before the owner's first liquidity only the owner may move tokens in or out of the pool.
                    // The owner's first transfer INTO the pool (adding liquidity) opens trading and starts the guard.
                    if (!ownerSide) revert TradingNotOpen();
                    if (toPair && from == own) {
                        tradingOpenedAt = block.timestamp;
                        emit TradingOpened(block.timestamp, block.timestamp + antiBotDuration);
                    }
                } else if (!ownerSide && block.timestamp < tradingOpenedAt + antiBotDuration) {
                    if (fromPair && antiBotMaxWalletBps != 0) {
                        // BUY: the buyer's balance after this transfer may not exceed the limit.
                        uint256 limit = (INITIAL_SUPPLY * antiBotMaxWalletBps) / BPS;
                        uint256 after_ = balanceOf(to) + amount;
                        if (after_ > limit) revert AntiBotMaxWalletExceeded(after_, limit);
                    } else if (toPair && antiBotSellBurnBps != 0) {
                        // SELL: a share is burned (to nobody — the owner gains nothing from it).
                        uint256 burnAmt = (amount * antiBotSellBurnBps) / BPS;
                        if (burnAmt != 0) {
                            super._update(from, address(0), burnAmt);
                            totalAntiBotBurned += burnAmt;
                            emit AntiBotBurned(from, burnAmt);
                            amount -= burnAmt;
                        }
                    }
                }
            }
        }

        uint256 taxAmount = 0;

        if (from != address(0) && to != address(0) && amount > 0) {
            bool senderExcluded = isExcludedFromTax[from];
            bool recipientExcluded = isExcludedFromTax[to];

            if (!senderExcluded && presaleBuyersExcluded && isPresaleBuyer[from]) {
                senderExcluded = true;
            }
            if (!recipientExcluded && presaleBuyersExcluded && isPresaleBuyer[to]) {
                recipientExcluded = true;
            }

            if (!senderExcluded && !recipientExcluded) {
                uint16 applicableTax = 0;

                if (isDexPair[from] && taxOnBuy) {
                    applicableTax = buyTax;
                } else if (isDexPair[to] && taxOnSell) {
                    applicableTax = sellTax;
                } else if (!isDexPair[from] && !isDexPair[to] && taxOnTransfer) {
                    applicableTax = transferTax;
                }

                if (applicableTax > 0 && presaleBuyersReducedTax > 0) {
                    if (isPresaleBuyer[from] || isPresaleBuyer[to]) {
                        applicableTax = presaleBuyersReducedTax < applicableTax
                            ? presaleBuyersReducedTax
                            : applicableTax;
                    }
                }

                if (applicableTax > 0) {
                    taxAmount = (amount * applicableTax) / 10000;
                }
            }
        }

        if (taxAmount > 0) {
            super._update(from, taxReceiver, taxAmount);
            super._update(from, to, amount - taxAmount);
        } else {
            super._update(from, to, amount);
        }
    }

    // ======================== PRESALE ========================

    function openPresale(uint256 rate_, uint256 tokensForPresale_, uint256 maxPerWallet_) external onlyOwner {
        require(!presaleActive, "GembaERC20Advanced: presale already active");
        require(!presaleFinalized, "GembaERC20Advanced: presale already finalized");
        require(rate_ > 0, "GembaERC20Advanced: zero rate");
        require(tokensForPresale_ > 0, "GembaERC20Advanced: zero tokens");
        require(maxPerWallet_ > 0, "GembaERC20Advanced: zero max per wallet");
        require(balanceOf(address(this)) >= tokensForPresale_, "GembaERC20Advanced: insufficient contract balance");

        presaleRate = rate_;
        presaleTokensLeft = tokensForPresale_;
        presaleMaxPerWallet = maxPerWallet_;
        presaleActive = true;

        emit PresaleOpened(rate_, tokensForPresale_, maxPerWallet_);
    }

    function buyPresale() external payable nonReentrant {
        require(presaleActive, "GembaERC20Advanced: presale not active");
        require(msg.value > 0, "GembaERC20Advanced: zero ETH");

        uint256 tokenAmount = (msg.value * presaleRate) / 1 ether;
        require(tokenAmount > 0, "GembaERC20Advanced: token amount zero");
        require(tokenAmount <= presaleTokensLeft, "GembaERC20Advanced: exceeds available");
        require(
            presalePurchased[msg.sender] + tokenAmount <= presaleMaxPerWallet,
            "GembaERC20Advanced: exceeds wallet limit"
        );

        presalePurchased[msg.sender] += tokenAmount;
        presaleTokensLeft -= tokenAmount;
        presaleEthCollected += msg.value;

        if (!isPresaleBuyer[msg.sender]) {
            isPresaleBuyer[msg.sender] = true;
        }

        super._update(address(this), msg.sender, tokenAmount);

        emit TokensPurchased(msg.sender, msg.value, tokenAmount);
    }

    function closePresale() external onlyOwner {
        require(presaleActive, "GembaERC20Advanced: presale not active");
        presaleActive = false;
        emit PresaleClosed();
    }

    function finalizePresale() external onlyOwner nonReentrant {
        require(!presaleActive, "GembaERC20Advanced: close presale first");
        require(!presaleFinalized, "GembaERC20Advanced: already finalized");

        presaleFinalized = true;

        // Everything the contract still holds goes back — not only what was opened. Tokens reserved for the presale
        // but never opened (or a presale never opened at all) were locked here forever (audit 26.11.2026).
        presaleTokensLeft = 0;
        uint256 unsold = balanceOf(address(this));
        if (unsold > 0) {
            super._update(address(this), owner(), unsold);
        }

        uint256 ethBalance = address(this).balance;
        if (ethBalance > 0) {
            (bool sent, ) = owner().call{value: ethBalance}("");
            require(sent, "GembaERC20Advanced: ETH transfer failed");
        }

        emit PresaleFinalized(ethBalance, unsold);
    }

    // ======================== LAUNCH GUARD (views) ========================

    function tradingOpen() public view returns (bool) {
        return tradingOpenedAt != 0;
    }

    /// @notice When the guard ends (0 while trading is not open).
    function antiBotEndsAt() public view returns (uint256) {
        return tradingOpenedAt == 0 ? 0 : tradingOpenedAt + antiBotDuration;
    }

    function isAntiBotActive() public view returns (bool) {
        return tradingOpenedAt != 0 && block.timestamp < tradingOpenedAt + antiBotDuration;
    }

    /// @notice Max balance a BUY may leave right now (0 = no limit).
    function currentMaxWallet() external view returns (uint256) {
        if (!isAntiBotActive() || antiBotMaxWalletBps == 0) return 0;
        return (INITIAL_SUPPLY * antiBotMaxWalletBps) / BPS;
    }

    /// @notice Share of a SELL burned right now, in bps (0 = none).
    function currentSellBurnBps() external view returns (uint256) {
        return isAntiBotActive() ? antiBotSellBurnBps : 0;
    }

    /// @dev Renouncing before the owner's first liquidity would leave the pool closed forever.
    function renounceOwnership() public override onlyOwner {
        if (tradingOpenedAt == 0) revert RenounceBeforeTradingOpen();
        super.renounceOwnership();
    }

    // ======================== TAX MANAGEMENT ========================

    function setTaxRates(uint16 buyTax_, uint16 sellTax_, uint16 transferTax_) external onlyOwner {
        require(buyTax_ <= MAX_TAX, "GembaERC20Advanced: buy tax exceeds 5%");
        require(sellTax_ <= MAX_TAX, "GembaERC20Advanced: sell tax exceeds 5%");
        require(transferTax_ <= MAX_TAX, "GembaERC20Advanced: transfer tax exceeds 5%");
        buyTax = buyTax_;
        sellTax = sellTax_;
        transferTax = transferTax_;
        emit TaxUpdated(buyTax_, sellTax_, transferTax_);
    }

    function setTaxConfig(bool onBuy_, bool onSell_, bool onTransfer_) external onlyOwner {
        taxOnBuy = onBuy_;
        taxOnSell = onSell_;
        taxOnTransfer = onTransfer_;
        emit TaxConfigUpdated(onBuy_, onSell_, onTransfer_);
    }

    function setTaxReceiver(address newReceiver) external onlyOwner {
        require(newReceiver != address(0), "GembaERC20Advanced: zero address");
        emit TaxReceiverUpdated(taxReceiver, newReceiver);
        taxReceiver = newReceiver;
    }

    function setPresaleBuyerTaxConfig(bool excluded_, uint16 reducedRate_) external onlyOwner {
        require(reducedRate_ <= MAX_TAX, "GembaERC20Advanced: reduced rate exceeds 5%");
        presaleBuyersExcluded = excluded_;
        presaleBuyersReducedTax = reducedRate_;
        emit PresaleBuyerTaxConfig(excluded_, reducedRate_);
    }

    // ======================== ADDRESS MANAGEMENT ========================

    function setExcludedFromTax(address account, bool excluded) external onlyOwner {
        isExcludedFromTax[account] = excluded;
        emit AddressExcluded(account, excluded);
    }

    function setDexPair(address pair, bool isPair) external onlyOwner {
        require(pair != address(0), "GembaERC20Advanced: zero address");
        isDexPair[pair] = isPair;
        emit DexPairUpdated(pair, isPair);
    }

    // ======================== VIEW ========================

    function presaleInfo() external view returns (
        bool active, bool finalized, uint256 rate,
        uint256 tokensLeft, uint256 maxPerWallet, uint256 ethCollected
    ) {
        return (presaleActive, presaleFinalized, presaleRate, presaleTokensLeft, presaleMaxPerWallet, presaleEthCollected);
    }
}
